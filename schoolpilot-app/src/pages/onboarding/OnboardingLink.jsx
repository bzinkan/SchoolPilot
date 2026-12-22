import { useOnboardingEnabled } from './api';

export default function OnboardingLink({ children, className }) {
  const enabled = useOnboardingEnabled();
  return enabled ? <a href="/onboarding" className={className}>{children}</a> : null;
}
