"use client";

import { useState } from "react";
import { signOut } from "next-auth/react";
import AuthProviderButtons from "../../components/auth/AuthProviderButtons";

const FINANCE_PROVIDERS = ["google", "github", "linkedin"];

export default function FinanceLoginClient({ callbackUrl, currentEmail, currentProvider, isSignedIn }) {
  const [status, setStatus] = useState("");

  return (
    <main className="finance-private-page">
      <section className="finance-auth-card">
        <div className="finance-auth-mark" aria-hidden="true"><svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><path d="M4 7h16v13H4zM4 7V4h13v3M15 11h5v5h-5z"/><path d="M16.5 13.5h.01"/></svg></div>
        <p className="finance-kicker">Private Finance</p>
        <h1>Your finances.<br />A clearer picture.</h1>
        <p>
          Plan your paydays, stay on top of bills, and see where your money is going.
        </p>
        <div className="finance-auth-divider"><span>Sign in to your private workspace</span></div>

        {isSignedIn && currentEmail ? (
          <div className="finance-auth-note">
            <span>Signed in as</span>
            <strong>{currentEmail}</strong>
            <p>{currentProvider === "microsoft-entra-id"
              ? "For finance, choose Google, GitHub or LinkedIn below and sign in with your verified owner email."
              : "If this is your owner account, verify its email and sign in again using an option below."}</p>
            <button
              type="button"
              onClick={() => signOut({ callbackUrl: "/finance/login" })}
            >
              Sign out
            </button>
          </div>
        ) : null}

        <AuthProviderButtons
          callbackUrl={callbackUrl || "/finance"}
          allowedProviders={FINANCE_PROVIDERS}
          showLabels
          onStatusChange={setStatus}
          className="finance-provider-list"
        />
        {status ? <p className="finance-auth-status" role="status">{status}</p> : null}
        <p className="finance-auth-privacy">Access is limited to the verified owner account on Google, GitHub or LinkedIn.</p>
        <a className="finance-auth-back" href="/">Back to portfolio</a>
      </section>
    </main>
  );
}
