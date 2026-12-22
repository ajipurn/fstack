export function MascotLight({ id }: { id: string }) {
  return (
    <radialGradient id={id} cx="32%" cy="18%" r="85%">
      <stop stopColor="color-mix(in oklab, currentColor 65%, white)" />
      <stop offset=".62" stopColor="currentColor" />
      <stop offset="1" stopColor="color-mix(in oklab, currentColor 82%, black)" />
    </radialGradient>
  );
}
