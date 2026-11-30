import type { Metadata } from "next";
import { PresentationDeck } from "@/components/presentation/presentation-deck";

export const metadata: Metadata = {
  title: "Inside the agent · Interactive presentation",
  description: "Explore Aevlo's product vision: personal agents, connected apps, recurring work, conversations, and a virtual workspace.",
};

export default function PresentationPage() {
  return <PresentationDeck />;
}
