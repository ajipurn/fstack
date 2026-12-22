import { Link } from "react-router";
import { PuiProvider, type PuiLinkProps } from "@/components/pui/pui-provider/pui-provider";
import { Spinner } from "../ui";
import { AppShell } from "./AppShell";
import { useSession } from "./session";
import { SignIn } from "./SignIn";

/** pui's links (Breadcrumb, …) navigate in the app, not with a page load. */
const RouterLink = ({ href, ...props }: PuiLinkProps) => (
  <Link to={href} {...props} />
);

/** Session gate: splash → sign-in → app shell. */
export function Root() {
  return (
    <PuiProvider link={RouterLink}>
      <Gate />
    </PuiProvider>
  );
}

function Gate() {
  const session = useSession();
  if (session.isPending) {
    return (
      <div className="grid min-h-dvh place-items-center text-muted">
        <Spinner />
      </div>
    );
  }
  if (!session.data) return <SignIn />;
  return <AppShell />;
}
