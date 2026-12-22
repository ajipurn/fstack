import { AiMascot, type MascotStatus } from "@/components/pui/ai-mascot/ai-mascot";
import { Button } from "@/components/pui/button/button";
import { PasswordField } from "@/components/pui/password-field/password-field";
import { useEffect, useState, type FormEvent } from "react";
import { errorMessage } from "../lib/api";
import { APP_NAME } from "./brand";
import { enter, useSignIn } from "./session";

/** How long the mascot shows "done" before the shell opens: its 420ms blend, then a beat. */
const DONE_MS = 700;

export function SignIn() {
  const signIn = useSignIn();
  const [key, setKey] = useState("");
  // A refusal belongs to the key that was tried: editing it clears the error.
  const failed = signIn.isError && signIn.variables?.key === key;
  const status: MascotStatus = signIn.isSuccess
    ? "done"
    : signIn.isPending
      ? "thinking"
      : failed
        ? "error"
        : key
          ? "listening"
          : "idle";

  useEffect(() => {
    const session = signIn.data;
    if (!session) return;
    const timer = setTimeout(() => enter(session), DONE_MS);
    return () => clearTimeout(timer);
  }, [signIn.data]);

  function submit(event: FormEvent) {
    event.preventDefault();
    signIn.mutate({ key });
  }

  return (
    <div className="auth-wrap">
      <div className="w-full max-w-[22rem] fade-up">
        <div className="panel">
          <div className="panel-body px-7 pb-7 pt-6">
            <div className="mb-6 flex flex-col items-center text-center">
              <div className="mb-2" aria-hidden="true">
                <AiMascot size={72} status={status} followPointer="page" />
              </div>
              <h1 className="text-lg font-semibold tracking-[-0.01em]">Sign in to {APP_NAME}</h1>
              <p className="mt-1 text-sm text-muted">Enter the access key for this workspace.</p>
            </div>
            <form onSubmit={submit} className="space-y-5">
              <PasswordField
                label="Access key"
                size="sm"
                messages={{ showPassword: "Show key", hidePassword: "Hide key" }}
                error={failed ? errorMessage(signIn.error) : undefined}
                autoFocus
                required
                value={key}
                onChange={(e) => setKey(e.target.value)}
              />
              <Button size="sm" type="submit" variant="primary" className="w-full" loading={signIn.isPending || signIn.isSuccess}>
                Continue
              </Button>
            </form>
          </div>
        </div>
      </div>
    </div>
  );
}
