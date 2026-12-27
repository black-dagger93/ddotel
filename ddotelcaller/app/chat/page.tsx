import type { Metadata } from "next";
import { connection } from "next/server";
import { Suspense } from "react";
import { getTargets } from "@/lib/targets";
import HelloForm from "./hello-form";

export const metadata: Metadata = {
  title: "Chat",
};

// Waits for a real request, so API_TARGETS is read at runtime.
async function Targets() {
  await connection();
  return <HelloForm targets={getTargets()} />;
}

export default function ChatPage() {
  return (
    <main className="p-8">
      <h1 className="text-3xl font-semibold">Chat</h1>
      <Suspense fallback={<p className="mt-4">Loading...</p>}>
        <Targets />
      </Suspense>
    </main>
  );
}
