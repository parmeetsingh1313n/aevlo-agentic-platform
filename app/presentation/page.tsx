import type { Metadata } from "next";
import { PresentationDeck } from "@/components/presentation/presentation-deck";

export const metadata: Metadata = {
  title: "Aevlo | Team 16 - Academic project presentation",
  description: "A 20-slide academic presentation covering Aevlo’s problem, objectives, literature, methodology, operational data, technology stack, results, comparison and IEEE references.",
};

export default function PresentationPage() {
  return <PresentationDeck />;
}
