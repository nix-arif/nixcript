import { requireOwner } from "@/lib/auth/require-permission";
import { getAllAssessments, getEligibleEmployees } from "@/server/performance";
import { AllAssessmentsClient } from "./all-assessments-client";

export default async function AllAssessmentsPage() {
  await requireOwner();
  const [rows, people] = await Promise.all([getAllAssessments(), getEligibleEmployees()]);
  return <AllAssessmentsClient rows={rows} people={people} />;
}
