import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "About",
};

export default function AboutPage() {
  return (
    <main className="p-8">
      <h1 className="text-3xl font-semibold">About</h1>
      <p className="mt-4">This is the about page.</p>
    </main>
  );
}
