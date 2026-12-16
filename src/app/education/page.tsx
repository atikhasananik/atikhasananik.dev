import EducationPage from "@/components/education/EducationPage";
import { pageMetadata } from "@/lib/seo";

export const metadata = pageMetadata(
  "Education",
  "Academic background of Atik Hasan Anik: a Diploma in Computer Science and Technology (2023–present), SSC in Science with a GPA of 3.94/5.00, and two NSDA Level-3 certifications in Computer Operation and Digital Marketing for Freelancing.",
  "/education",
);

const page = () => <EducationPage />;

export default page;
