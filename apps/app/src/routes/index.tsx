import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/")({
  component: Home,
});

function Home() {
  return (
    <main style={{ fontFamily: "system-ui, sans-serif", padding: "2rem" }}>
      <h1>better-rewards</h1>
      <p>Self-hosted referral tracking and partner commissions for your SaaS.</p>
    </main>
  );
}
