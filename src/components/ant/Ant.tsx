"use client";

import type { ReactNode } from "react";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { motion, useAnimationFrame, useMotionValue } from "framer-motion";
import {
  ANT_COUNT,
  MARGIN,
  MAX_FOODS,
  SMASH_RADIUS,
  clamp,
  createAnt,
  createFood,
  rand,
  smashAnt,
  stepSimulation,
  type AntMode,
  type AntSim,
  type FoodSim,
  type SimEvent,
  type SpriteHandle,
} from "./ant-simulation";

const REDUCED_MOTION = "(prefers-reduced-motion: reduce)";

// Framer's useReducedMotion only samples the query once, so subscribe
// directly to react to OS-level preference changes.
const subscribeReducedMotion = (onChange: () => void) => {
  const query = window.matchMedia(REDUCED_MOTION);
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
};

const getReducedMotion = () => window.matchMedia(REDUCED_MOTION).matches;
const getReducedMotionOnServer = () => false;

const EASE = [0.22, 1, 0.36, 1] as const;

// Clicks on these keep their normal behaviour instead of dropping food.
const INTERACTIVE =
  "a, button, [role='button'], input, textarea, select, label, summary, [contenteditable='true'], [data-cursor-hover]";

const legs = [
  // Tripod A
  { d: "M42 21 L50 10 L60 6", origin: "42px 21px", alt: false },
  { d: "M37 28 L42 39 L48 45", origin: "37px 28px", alt: false },
  { d: "M30 20 L30 9 L28 3", origin: "30px 20px", alt: false },
  // Tripod B
  { d: "M42 27 L50 38 L60 42", origin: "42px 27px", alt: true },
  { d: "M37 20 L42 9 L48 3", origin: "37px 20px", alt: true },
  { d: "M30 28 L30 39 L28 45", origin: "30px 28px", alt: true },
] as const;

const FOOD_GLYPHS: ReactNode[] = [
  <ellipse key="seed" cx="8" cy="8" rx="6.6" ry="3.2" />,
  <g key="sugar">
    <rect x="2.8" y="3" width="3.4" height="3.4" />
    <rect x="9.2" y="4.2" width="3" height="3" />
    <rect x="5.8" y="9.6" width="3.6" height="3.6" />
  </g>,
  <path key="crumb" d="M2.6 9.4 L6 3.6 L13.4 5.6 L11 11.6 L4.6 12.2 Z" />,
];

/* -------------------------------- ant sprite ------------------------------- */

type AntSpriteProps = {
  id: number;
  initialX: number;
  initialY: number;
  onRegister: (id: number, handle: SpriteHandle | null) => void;
};

const AntSprite = ({ id, initialX, initialY, onRegister }: AntSpriteProps) => {
  const x = useMotionValue(initialX);
  const y = useMotionValue(initialY);
  const rotate = useMotionValue(0);
  const scale = useMotionValue(1);
  const [mode, setMode] = useState<AntMode>("stand");

  useEffect(() => {
    onRegister(id, { x, y, rotate, scale, setMode });
    return () => onRegister(id, null);
  }, [id, onRegister, x, y, rotate, scale]);

  return (
    <motion.div
      aria-hidden="true"
      className="pointer-events-none absolute top-0 left-0 -mt-2 -ml-3 text-white will-change-transform"
      style={{ x, y, rotate, scale }}
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      transition={{ duration: 0.4, ease: EASE }}
    >
      <svg
        className={`ant ant--${mode}`}
        width="24"
        height="16"
        viewBox="0 0 72 48"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
      >
        <g fill="currentColor">
          <ellipse cx="16" cy="24" rx="13" ry="9.5" />
          <ellipse cx="37" cy="24" rx="9" ry="7" />
          <ellipse cx="55" cy="24" rx="8" ry="6.8" />
        </g>

        <g
          stroke="currentColor"
          strokeWidth="2.4"
          strokeLinecap="square"
          strokeLinejoin="miter"
        >
          {legs.map((leg) => (
            <path
              key={leg.d}
              d={leg.d}
              className={`ant-leg ${leg.alt ? "ant-leg--alt" : ""}`}
              style={{ transformOrigin: leg.origin }}
            />
          ))}

          <path
            d="M60 21 L70 12"
            className="ant-antenna"
            style={{ transformOrigin: "60px 21px" }}
          />
          <path
            d="M60 27 L70 36"
            className="ant-antenna"
            style={{ transformOrigin: "60px 27px" }}
          />

          <path d="M62 22 L68 20" strokeWidth="1.8" />
          <path d="M62 26 L68 28" strokeWidth="1.8" />
        </g>
      </svg>
    </motion.div>
  );
};

/* --------------------------------- splat ---------------------------------- */

const SplatArt = () => (
  <svg
    width="44"
    height="44"
    viewBox="0 0 44 44"
    fill="none"
    stroke="currentColor"
    strokeWidth="2.5"
    strokeLinecap="square"
    aria-hidden="true"
  >
    <path d="M22 22 L22 7" />
    <path d="M22 22 L34 13" />
    <path d="M22 22 L37 24" />
    <path d="M22 22 L32 34" />
    <path d="M22 22 L18 37" />
    <path d="M22 22 L7 31" />
    <path d="M22 22 L6 16" />
    <path d="M22 22 L14 6" />
    <circle cx="22" cy="22" r="3.5" fill="currentColor" stroke="none" />
  </svg>
);

type Splat = {
  id: number;
  x: number;
  y: number;
  rotation: number;
};

/* ---------------------------------- game ---------------------------------- */

type AntView = {
  id: number;
  x: number;
  y: number;
};

/**
 * A tiny monochrome ecosystem above the page. Ants wander naturally, hunt
 * dropped food, feed, grow, and can be smashed. All per-frame state lives in
 * refs + MotionValues so the animation loop never re-renders React; only
 * structural changes (spawn, food eaten, respawn) touch state.
 */
const Ant = () => {
  const reduceMotion = useSyncExternalStore(
    subscribeReducedMotion,
    getReducedMotion,
    getReducedMotionOnServer,
  );

  const [ants, setAnts] = useState<AntView[]>([]);
  const [foods, setFoods] = useState<FoodSim[]>([]);
  const [splats, setSplats] = useState<Splat[]>([]);

  const antsRef = useRef<AntSim[]>([]);
  const foodsRef = useRef<FoodSim[]>([]);
  const spritesRef = useRef(new Map<number, SpriteHandle>());
  const foodElsRef = useRef(new Map<number, HTMLElement>());
  const boundsRef = useRef({ w: 1200, h: 800 });
  const pointerRef = useRef({ x: -9999, y: -9999, at: -9999 });
  const downRef = useRef<{ x: number; y: number; at: number } | null>(null);
  const nextAntId = useRef(1);
  const nextFoodId = useRef(1);
  const nextSplatId = useRef(1);
  const respawnTimers = useRef(new Set<number>());
  const splatTimers = useRef(new Set<number>());
  const blockClick = useRef(false);
  const spawned = useRef(false);
  const layerRef = useRef<HTMLDivElement | null>(null);
  const scrollRef = useRef(-1);

  const registerSprite = useCallback(
    (id: number, handle: SpriteHandle | null) => {
      if (handle) spritesRef.current.set(id, handle);
      else spritesRef.current.delete(id);
    },
    [],
  );

  const registerFood = useCallback((id: number, el: HTMLElement | null) => {
    if (el) foodElsRef.current.set(id, el);
    else foodElsRef.current.delete(id);
  }, []);

  const spawnAnt = useCallback(() => {
    const { w, h } = boundsRef.current;
    const ant = createAnt(
      nextAntId.current++,
      rand(w * 0.15, w * 0.85),
      rand(h * 0.18, h * 0.8),
      performance.now(),
    );

    antsRef.current.push(ant);
    setAnts((previous) => [
      ...previous,
      { id: ant.id, x: ant.x, y: ant.y },
    ]);
  }, []);

  const scheduleRespawn = useCallback(() => {
    const timer = window.setTimeout(() => {
      respawnTimers.current.delete(timer);
      spawnAnt();
    }, rand(2500, 4000));

    respawnTimers.current.add(timer);
  }, [spawnAnt]);

  const addSplat = useCallback((x: number, y: number) => {
    const id = nextSplatId.current++;
    const rotation = rand(-24, 24);

    setSplats((previous) => [...previous, { id, x, y, rotation }]);

    const timer = window.setTimeout(() => {
      splatTimers.current.delete(timer);
      setSplats((previous) => previous.filter((splat) => splat.id !== id));
    }, 600);

    splatTimers.current.add(timer);
  }, []);

  const addFood = useCallback((clientX: number, clientY: number) => {
    const { w, h } = boundsRef.current;
    const scrollY = window.scrollY;
    const food = createFood(
      nextFoodId.current++,
      clamp(clientX, MARGIN, w - MARGIN),
      // Stored in page space so a dropped seed keeps its spot on the page
      // while the visitor scrolls.
      clamp(clientY, MARGIN, h - MARGIN) + scrollY,
    );

    foodsRef.current.push(food);

    if (foodsRef.current.length > MAX_FOODS) {
      const removed = foodsRef.current.shift();
      if (removed) {
        foodElsRef.current.delete(removed.id);

        if (removed.claimedBy !== null) {
          const owner = antsRef.current.find(
            (ant) => ant.id === removed.claimedBy,
          );
          if (owner) {
            owner.foodId = null;
            if (owner.mode === "seek" || owner.mode === "feed") {
              owner.mode = "stand";
              owner.modeUntil = performance.now() + 300;
            }
          }
        }
      }
    }

    setFoods([...foodsRef.current]);
  }, []);

  const smashAt = useCallback(
    (clientX: number, clientY: number) => {
      let victim: AntSim | null = null;
      let bestDistance = Infinity;

      for (const ant of antsRef.current) {
        if (!ant.alive || ant.mode === "smashed") continue;

        const distance = Math.hypot(ant.x - clientX, ant.y - clientY);
        if (distance <= SMASH_RADIUS * ant.scale && distance < bestDistance) {
          bestDistance = distance;
          victim = ant;
        }
      }

      if (!victim) return false;

      const food = smashAnt(victim, foodsRef.current);

      if (food) {
        const el = foodElsRef.current.get(food.id);
        if (el) el.style.transform = "scale(1)";
      }

      addSplat(clientX, clientY);

      // Stop the click that follows this tap from also activating the
      // element the ant happened to be standing on.
      blockClick.current = true;
      window.setTimeout(() => {
        blockClick.current = false;
      }, 160);

      return true;
    },
    [addSplat],
  );

  const handleEvents = useCallback(
    (events: SimEvent[]) => {
      for (const event of events) {
        if (event.type === "ant-smashed") {
          const index = antsRef.current.findIndex(
            (ant) => ant.id === event.antId,
          );
          if (index >= 0) antsRef.current.splice(index, 1);
          setAnts((previous) =>
            previous.filter((ant) => ant.id !== event.antId),
          );
          scheduleRespawn();
        } else {
          // Both eaten and expired seeds are already gone from the ref array.
          const index = foodsRef.current.findIndex(
            (food) => food.id === event.foodId,
          );
          if (index >= 0) foodsRef.current.splice(index, 1);
          foodElsRef.current.delete(event.foodId);
          setFoods([...foodsRef.current]);
        }
      }
    },
    [scheduleRespawn],
  );

  useEffect(() => {
    boundsRef.current = { w: window.innerWidth, h: window.innerHeight };

    if (reduceMotion) return;

    // Captured once so the cleanup closes over stable collections.
    const respawns = respawnTimers.current;
    const splatTimeouts = splatTimers.current;
    const spriteMap = spritesRef.current;
    const foodMap = foodElsRef.current;

    scrollRef.current = window.scrollY;
    layerRef.current?.style.setProperty("--ant-scroll", `${-window.scrollY}px`);

    for (let index = 0; index < ANT_COUNT; index += 1) spawnAnt();
    spawned.current = true;

    const onResize = () => {
      const next = { w: window.innerWidth, h: window.innerHeight };
      boundsRef.current = next;

      for (const ant of antsRef.current) {
        ant.x = clamp(ant.x, MARGIN, next.w - MARGIN);
        ant.y = clamp(ant.y, MARGIN, next.h - MARGIN);
        ant.targetX = clamp(ant.targetX, MARGIN, next.w - MARGIN);
        ant.targetY = clamp(ant.targetY, MARGIN, next.h - MARGIN);
      }

      for (const food of foodsRef.current) {
        food.x = clamp(food.x, MARGIN, next.w - MARGIN);
        food.y = clamp(
          food.y,
          MARGIN,
          Math.max(next.h, document.documentElement.scrollHeight) - MARGIN,
        );
      }

      setFoods([...foodsRef.current]);
    };

    const onPointer = (event: PointerEvent) => {
      pointerRef.current = {
        x: event.clientX,
        y: event.clientY,
        at: performance.now(),
      };
    };

    const onPointerDown = (event: PointerEvent) => {
      if (!event.isPrimary || event.button !== 0) return;
      downRef.current = {
        x: event.clientX,
        y: event.clientY,
        at: performance.now(),
      };
    };

    const onPointerUp = (event: PointerEvent) => {
      if (!event.isPrimary || event.button !== 0) return;

      const down = downRef.current;
      downRef.current = null;
      if (!down) return;

      // Ignore drags (text selection) and long presses.
      if (performance.now() - down.at > 350) return;
      if (Math.hypot(event.clientX - down.x, event.clientY - down.y) > 6) {
        return;
      }

      const target = event.target;
      if (target instanceof Element && target.closest("#site-menu")) return;
      if (document.getElementById("site-menu")) return;

      // Smashing an ant wins over placing food.
      if (smashAt(event.clientX, event.clientY)) return;

      // Links, buttons, and form controls keep their normal behaviour.
      if (target instanceof Element && target.closest(INTERACTIVE)) return;

      addFood(event.clientX, event.clientY);
    };

    const onClickCapture = (event: MouseEvent) => {
      if (!blockClick.current) return;
      blockClick.current = false;
      event.preventDefault();
      event.stopPropagation();
    };

    window.addEventListener("resize", onResize);
    window.addEventListener("pointermove", onPointer, { passive: true });
    window.addEventListener("pointerdown", onPointer, { passive: true });
    window.addEventListener("pointerdown", onPointerDown, { passive: true });
    window.addEventListener("pointerup", onPointerUp, { passive: true });
    window.addEventListener("click", onClickCapture, true);

    return () => {
      window.removeEventListener("resize", onResize);
      window.removeEventListener("pointermove", onPointer);
      window.removeEventListener("pointerdown", onPointer);
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("click", onClickCapture, true);

      for (const timer of respawns) window.clearTimeout(timer);
      respawns.clear();
      for (const timer of splatTimeouts) window.clearTimeout(timer);
      splatTimeouts.clear();

      antsRef.current = [];
      foodsRef.current = [];
      spriteMap.clear();
      foodMap.clear();
      downRef.current = null;
      spawned.current = false;

      setAnts([]);
      setFoods([]);
      setSplats([]);
    };
  }, [reduceMotion, spawnAnt, smashAt, addFood]);

  useAnimationFrame((_time, delta) => {
    if (reduceMotion || !spawned.current) return;

    // Food is stored in page space; the CSS variable shifts every seed by the
    // current scroll offset so it stays glued to the spot it was dropped on.
    const scrollY = window.scrollY;
    if (scrollY !== scrollRef.current) {
      scrollRef.current = scrollY;
      layerRef.current?.style.setProperty("--ant-scroll", `${-scrollY}px`);
    }

    const events = stepSimulation({
      ants: antsRef.current,
      foods: foodsRef.current,
      bounds: boundsRef.current,
      scrollY,
      pointer: pointerRef.current,
      now: performance.now(),
      dt: Math.min(delta, 48) / 1000,
      sprites: spritesRef.current,
      foodEls: foodElsRef.current,
    });

    if (events.length > 0) handleEvents(events);
  });

  if (reduceMotion) return null;

  return (
    <div
      ref={layerRef}
      aria-hidden="true"
      // One fixed, blended layer. Ants live in viewport coordinates; food is
      // offset by the scroll position so it keeps its place on the page.
      className="pointer-events-none fixed inset-0 z-40 overflow-hidden mix-blend-difference"
    >
      {ants.map((ant) => (
        <AntSprite
          key={ant.id}
          id={ant.id}
          initialX={ant.x}
          initialY={ant.y}
          onRegister={registerSprite}
        />
      ))}

      {foods.map((food) => (
        <span
          key={food.id}
          className="absolute"
          style={{
            left: food.x,
            top: food.y,
            // Page-anchored: the seed keeps the spot where it was dropped.
            transform: "translateY(var(--ant-scroll, 0px))",
          }}
        >
          <span
            ref={(el) => registerFood(food.id, el)}
            className="absolute block text-white will-change-transform"
            style={{
              left: -food.size,
              top: -food.size,
              width: food.size * 2,
              height: food.size * 2,
            }}
          >
            <svg
              width="100%"
              height="100%"
              viewBox="0 0 16 16"
              fill="currentColor"
              style={{ transform: `rotate(${food.rotation}deg)` }}
            >
              {FOOD_GLYPHS[food.variant]}
            </svg>
          </span>
        </span>
      ))}

      {splats.map((splat) => (
        <span
          key={splat.id}
          className="ant-splat absolute text-white"
          style={{ left: splat.x, top: splat.y }}
        >
          <span
            className="block"
            style={{ transform: `rotate(${splat.rotation}deg)` }}
          >
            <SplatArt />
          </span>
        </span>
      ))}
    </div>
  );
};

export default Ant;
