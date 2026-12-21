import type { Metadata } from "next";
import "leaflet/dist/leaflet.css";
import "./globals.css";

export const metadata: Metadata = {
  title: "WALK 2026 | 気分で選ぶ、2,026mの散歩道",
  description: "今日の気分や歩きたい場所から、約2,026mの散歩コースを見つけよう。",
  robots: { index: false, follow: false },
};

export default function Layout({ children }: { children: React.ReactNode }) {
  return <html lang="ja"><body>{children}</body></html>;
}
