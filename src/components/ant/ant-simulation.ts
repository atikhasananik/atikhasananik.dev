/**
 * Ant feeding-game simulation.
 *
 * All per-frame state lives in plain mutable objects held by refs in `Ant.tsx`
 * — nothing in here touches React. The renderer only receives structural
 * events (a seed was eaten or expired, an ant finished its smash animation)
 * and writes positions/scales straight onto Framer MotionValues.
 */

export const ANT_COUNT = 3;
export const MARGIN = 26;
export const MAX_FOODS = 20;
export const FEED_RADIUS = 9;
export const SMASH_RADIUS = 22;
export const MAX_SCALE = 1.9;
export const GROWTH_STEP = 0.12;
export const FLEE_RADIUS = 72;
export const FLEE_CLEAR = 120;

/** How long an untouched seed stays on the page, and how long it fades out. */
export const FOOD_LIFETIME = 15000;
export const FOOD_FADE = 2500;

const WALK_SPEED = [46, 64] as const;
const SPRINT_SPEED = [300, 430] as const;
const SEEK_SPEED = [64, 86] as const;
const RAD = Math.PI / 180;

export const rand = (min: number, max: number) => min + Math.random() * (max - min);

export const clamp = (value: number, min: number, max: number) =>
  Math.min(Math.max(value, min), max);

export type AntMode = "stand" | "walk" | "sprint" | "seek" | "feed" | "smashed";

export type FoodVariant = 0 | 1 | 2;

export type AntSim = {
  id: number;
  x: number;
  y: number;
  heading: number;
  speed: number;
  mode: AntMode;
  renderedMode: AntMode;
  modeUntil: number;
  targetX: number;
  targetY: number;
  foodId: number | null;
  feedProgress: number;
  feedDuration: number; // milliseconds
  scale: number;
  targetScale: number;
  eaten: number;
  alive: boolean;
  deadEmitted: boolean;
};

export type FoodSim = {
  id: number;
  /** Page coordinates: `x` is the same as the client x, `y` is document-relative. */
  x: number;
  y: number;
  size: number;
  rotation: number;
  variant: FoodVariant;
  claimedBy: number | null;
  remaining: number;
  /** Milliseconds left before it goes stale (paused while an ant is after it). */
  life: number;
};

/** Structural subset of a Framer MotionValue so this module stays framework-free. */
export type SpriteHandle = {
  x: { set: (value: number) => void };
  y: { set: (value: number) => void };
  rotate: { set: (value: number) => void };
  scale: { set: (value: number) => void };
  setMode: (mode: AntMode) => void;
};

export type SimEvent =
  | { type: "food-eaten"; foodId: number }
  | { type: "food-expired"; foodId: number }
  | { type: "ant-smashed"; antId: number };

export type SimContext = {
  ants: AntSim[];
  foods: FoodSim[];
  bounds: { w: number; h: number };
  /** Window scroll offset: food is stored in page space, ants in viewport space. */
  scrollY: number;
  pointer: { x: number; y: number; at: number };
  now: number;
  dt: number;
  sprites: Map<number, SpriteHandle>;
  foodEls: Map<number, HTMLElement>;
};

export const createAnt = (id: number, x: number, y: number, now: number): AntSim => ({
  id,
  x,
  y,
  heading: rand(0, 360),
  speed: rand(...WALK_SPEED),
  mode: "stand",
  renderedMode: "stand",
  modeUntil: now + rand(400, 2200),
  targetX: x,
  targetY: y,
  foodId: null,
  feedProgress: 0,
  feedDuration: 600,
  scale: 1,
  targetScale: 1,
  eaten: 0,
  alive: true,
  deadEmitted: false,
});

export const createFood = (id: number, x: number, y: number): FoodSim => ({
  id,
  x,
  y,
  size: rand(5, 8),
  rotation: rand(0, 180),
  variant: Math.floor(rand(0, 3)) as FoodVariant,
  claimedBy: null,
  remaining: 1,
  life: FOOD_LIFETIME,
});

/** Freeze an ant and start its shrink-out. Returns its in-progress meal, if any. */
export const smashAnt = (ant: AntSim, foods: FoodSim[]): FoodSim | null => {
  ant.alive = false;
  ant.mode = "smashed";
  ant.targetScale = 0;
  ant.foodId = null;

  const food = foods.find((item) => item.claimedBy === ant.id) ?? null;

  // A half-eaten meal goes back to full so another ant can finish it.
  if (food) {
    food.claimedBy = null;
    food.remaining = 1;
  }

  return food;
};

const syncSprite = (ant: AntSim, sprite: SpriteHandle | undefined) => {
  if (!sprite) return;

  sprite.x.set(ant.x);
  sprite.y.set(ant.y);
  sprite.rotate.set(ant.heading);
  sprite.scale.set(ant.scale);

  if (ant.renderedMode !== ant.mode) {
    ant.renderedMode = ant.mode;
    sprite.setMode(ant.mode);
  }
};

const startRoute = (ant: AntSim, now: number, w: number, h: number) => {
  let nextX = ant.x;
  let nextY = ant.y;

  // Pick a waypoint that is actually worth walking to.
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const angle = rand(0, Math.PI * 2);
    const distance = rand(150, Math.max(180, Math.min(w, h) * 0.55));
    nextX = clamp(ant.x + Math.cos(angle) * distance, MARGIN, w - MARGIN);
    nextY = clamp(ant.y + Math.sin(angle) * distance, MARGIN, h - MARGIN);

    if (Math.hypot(nextX - ant.x, nextY - ant.y) > 110) break;
  }

  ant.targetX = nextX;
  ant.targetY = nextY;

  if (Math.random() < 0.18) {
    ant.mode = "sprint";
    ant.speed = rand(...SPRINT_SPEED);
    ant.modeUntil = now + rand(550, 1200);
  } else {
    ant.mode = "walk";
    ant.speed = rand(...WALK_SPEED);
    ant.modeUntil = now + rand(3600, 8000);
  }
};

/** How far apart two ants like to stay, given their current body sizes. */
const personalSpace = (a: AntSim, b: AntSim) =>
  32 + 12 * Math.max(a.scale, b.scale);

const moveAnt = (
  ant: AntSim,
  dt: number,
  speed: number,
  ants: AntSim[],
  w: number,
  h: number,
  aimX?: number,
  aimY?: number,
) => {
  // `aimX/aimY` are already a vector from the ant to its goal; otherwise the
  // current waypoint is used.
  const goalX = aimX ?? (ant.targetX - ant.x);
  const goalY = aimY ?? (ant.targetY - ant.y);
  const goalLength = Math.hypot(goalX, goalY) || 1;

  let dirX = goalX / goalLength;
  let dirY = goalY / goalLength;

  // Blend a repulsion into the *direction* (not the goal delta) so crowded
  // ants actually swerve instead of ploughing through each other.
  for (const other of ants) {
    if (other.id === ant.id || other.mode === "smashed") continue;

    const ox = ant.x - other.x;
    const oy = ant.y - other.y;
    const distance = Math.hypot(ox, oy);
    const space = personalSpace(ant, other);

    if (distance > 0 && distance < space) {
      const weight = (1 - distance / space) * 2.4;
      dirX += (ox / distance) * weight;
      dirY += (oy / distance) * weight;
    }
  }

  const desired = Math.atan2(dirY, dirX) / RAD;
  const diff = ((desired - ant.heading + 540) % 360) - 180;
  const maxTurn = (ant.mode === "sprint" ? 520 : 240) * dt;
  ant.heading += clamp(diff, -maxTurn, maxTurn);

  const step = speed * dt;
  ant.x = clamp(ant.x + Math.cos(ant.heading * RAD) * step, MARGIN, w - MARGIN);
  ant.y = clamp(ant.y + Math.sin(ant.heading * RAD) * step, MARGIN, h - MARGIN);
};

/**
 * Hard positional nudge for the rare cases where steering alone cannot win
 * (two ants running head-on, or several ants reacting to the same pointer).
 */
const separate = (ant: AntSim, ants: AntSim[], dt: number, w: number, h: number) => {
  for (const other of ants) {
    if (other.id === ant.id || other.mode === "smashed") continue;

    const ox = ant.x - other.x;
    const oy = ant.y - other.y;
    const distance = Math.hypot(ox, oy);
    const space = personalSpace(ant, other);

    if (distance > 0 && distance < space) {
      const push = (space - distance) * 0.5 * Math.min(1, dt * 30);
      ant.x = clamp(ant.x + (ox / distance) * push, MARGIN, w - MARGIN);
      ant.y = clamp(ant.y + (oy / distance) * push, MARGIN, h - MARGIN);
    }
  }
};

export const stepSimulation = ({
  ants,
  foods,
  bounds,
  scrollY,
  pointer,
  now,
  dt,
  sprites,
  foodEls,
}: SimContext): SimEvent[] => {
  const events: SimEvent[] = [];
  const { w, h } = bounds;

  // Food lives in page space, ants in viewport space. A seed only counts as a
  // target while it is actually on screen, otherwise ants would walk to the
  // edge chasing something the visitor cannot see.
  const onScreen = (food: FoodSim) => {
    const viewY = food.y - scrollY;
    return viewY >= MARGIN && viewY <= h - MARGIN;
  };

  // Seeds go stale on their own. The clock pauses while an ant is on its way,
  // so a meal that is already claimed never vanishes mid-approach.
  for (let index = foods.length - 1; index >= 0; index -= 1) {
    const food = foods[index];
    if (food.claimedBy !== null) continue;

    food.life -= dt * 1000;

    if (food.life <= 0) {
      events.push({ type: "food-expired", foodId: food.id });
      foods.splice(index, 1);
      continue;
    }

    if (food.life < FOOD_FADE) {
      const el = foodEls.get(food.id);
      if (el) el.style.opacity = `${food.life / FOOD_FADE}`;
    }
  }

  for (const ant of ants) {
    const sprite = sprites.get(ant.id);

    // Growth and smash-shrink share one smooth lerp.
    const ease = ant.mode === "smashed" ? 14 : 5;
    ant.scale += (ant.targetScale - ant.scale) * Math.min(1, dt * ease);

    if (ant.mode === "smashed") {
      if (!ant.deadEmitted && ant.scale < 0.08) {
        ant.deadEmitted = true;
        events.push({ type: "ant-smashed", antId: ant.id });
      }
      syncSprite(ant, sprite);
      continue;
    }

    if (ant.mode === "feed") {
      const food = foods.find((item) => item.id === ant.foodId);

      if (!food) {
        ant.mode = "stand";
        ant.foodId = null;
        ant.modeUntil = now + rand(200, 500);
      } else {
        ant.feedProgress += (dt * 1000) / ant.feedDuration;
        const progress = Math.min(1, ant.feedProgress);
        food.remaining = 1 - progress;

        const el = foodEls.get(food.id);
        if (el) {
          const shrink = Math.max(0.05, 1 - progress * 0.95);
          el.style.transform = `scale(${shrink})`;
        }

        syncSprite(ant, sprite);

        if (progress >= 1) {
          ant.foodId = null;
          ant.eaten += 1;
          ant.targetScale = Math.min(MAX_SCALE, 1 + ant.eaten * GROWTH_STEP);
          ant.mode = "stand";
          ant.modeUntil = now + rand(250, 700);
          events.push({ type: "food-eaten", foodId: food.id });
        }

        continue;
      }
    }

    // Drop a claim whose food vanished, was taken, or scrolled off screen.
    if (ant.foodId !== null) {
      const owned = foods.find(
        (item) => item.id === ant.foodId && item.claimedBy === ant.id,
      );

      if (!owned || !onScreen(owned)) {
        if (owned) owned.claimedBy = null;
        ant.foodId = null;
        if (ant.mode === "seek") {
          ant.mode = "stand";
          ant.modeUntil = now + rand(150, 400);
        }
      }
    }

    // Claim the nearest unclaimed food that is currently visible.
    if (ant.foodId === null) {
      let best: FoodSim | null = null;
      let bestDistance = Infinity;

      for (const food of foods) {
        if (food.claimedBy !== null || !onScreen(food)) continue;
        const distance = Math.hypot(food.x - ant.x, food.y - scrollY - ant.y);
        if (distance < bestDistance) {
          bestDistance = distance;
          best = food;
        }
      }

      if (best) {
        best.claimedBy = ant.id;
        ant.foodId = best.id;
        ant.mode = "seek";
        ant.speed = rand(...SEEK_SPEED);

        // A seed that was mid-fade pops back to solid once an ant commits.
        const el = foodEls.get(best.id);
        if (el) el.style.opacity = "1";
      }
    }

    // Head for the claimed food.
    if (ant.foodId !== null) {
      const food = foods.find((item) => item.id === ant.foodId);

      if (!food) {
        syncSprite(ant, sprite);
        continue;
      }

      const dx = food.x - ant.x;
      const dy = food.y - scrollY - ant.y;
      const distance = Math.hypot(dx, dy);

      if (distance <= FEED_RADIUS) {
        ant.mode = "feed";
        ant.feedProgress = 0;
        ant.feedDuration = rand(450, 800);
        ant.heading = Math.atan2(dy, dx) / RAD;
        syncSprite(ant, sprite);
        continue;
      }

      const arrive =
        distance < 44 ? Math.max(18, ant.speed * (distance / 44)) : ant.speed;

      moveAnt(ant, dt, arrive, ants, w, h, dx, dy);
      separate(ant, ants, dt, w, h);
      syncSprite(ant, sprite);
      continue;
    }

    // No food: wander exactly like the original ant.
    const cursor = pointer;
    const pointerFresh = now - cursor.at < 1400;
    const cursorDistance = Math.hypot(ant.x - cursor.x, ant.y - cursor.y);
    const startled = pointerFresh && cursorDistance < FLEE_RADIUS;

    if (startled) {
      if (ant.mode !== "sprint") {
        ant.mode = "sprint";
        ant.speed = rand(...SPRINT_SPEED);
      }

      const length = Math.max(1, cursorDistance);
      ant.targetX = clamp(
        ant.x + ((ant.x - cursor.x) / length) * 260,
        MARGIN,
        w - MARGIN,
      );
      ant.targetY = clamp(
        ant.y + ((ant.y - cursor.y) / length) * 260,
        MARGIN,
        h - MARGIN,
      );
      ant.modeUntil = now + 650;
    } else if (ant.mode === "stand" && now >= ant.modeUntil) {
      startRoute(ant, now, w, h);
    } else if (
      ant.mode === "walk" &&
      (now >= ant.modeUntil ||
        Math.hypot(ant.targetX - ant.x, ant.targetY - ant.y) < 7)
    ) {
      ant.mode = "stand";
      ant.modeUntil = now + rand(500, 2400);
    } else if (
      ant.mode === "sprint" &&
      (now >= ant.modeUntil ||
        (pointerFresh && cursorDistance > FLEE_CLEAR) ||
        Math.hypot(ant.targetX - ant.x, ant.targetY - ant.y) < 8)
    ) {
      ant.mode = "stand";
      ant.modeUntil = now + rand(350, 900);
    }

    if (ant.mode === "stand") {
      syncSprite(ant, sprite);
      continue;
    }

    moveAnt(ant, dt, ant.speed, ants, w, h);
    separate(ant, ants, dt, w, h);
    syncSprite(ant, sprite);
  }

  // Consumed food leaves the shared array; the manager mirrors it in React.
  if (events.some((event) => event.type === "food-eaten")) {
    for (let index = foods.length - 1; index >= 0; index -= 1) {
      const eaten = events.some(
        (event) =>
          event.type === "food-eaten" && event.foodId === foods[index].id,
      );
      if (eaten) foods.splice(index, 1);
    }
  }

  return events;
};
