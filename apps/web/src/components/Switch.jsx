// The one on/off switch (audit 12-17: 17 hand-made copies in 4 sizes; Providers' thumbs ran out of
// their track in LTR). Always laid out left-to-right so the thumb's travel is the same in both
// languages; `busy` shows a small spinner beside it and blocks a second flip until the answer.
import { Switch as RadixSwitch } from "radix-ui";
import { Loader2 } from "lucide-react";

const SIZES = {
  sm: { root: "h-5 w-9", thumb: "size-4 data-[state=checked]:translate-x-4" },
  md: { root: "h-6 w-11", thumb: "size-5 data-[state=checked]:translate-x-5" },
};

export function Switch({ checked, onCheckedChange, disabled = false, busy = false, size = "md", label, title, className = "", ...rest }) {
  const s = SIZES[size] || SIZES.md;
  return (
    <span className={`inline-flex shrink-0 items-center gap-1.5 ${className}`}>
      {busy ? <Loader2 className="size-3.5 animate-spin text-muted-foreground" aria-hidden /> : null}
      <RadixSwitch.Root
        dir="ltr"
        checked={Boolean(checked)}
        onCheckedChange={onCheckedChange}
        disabled={disabled || busy}
        aria-label={label}
        aria-busy={busy || undefined}
        title={title || label}
        className={`relative inline-flex ${s.root} shrink-0 cursor-pointer items-center rounded-full bg-muted-foreground/25 p-0.5 transition-colors duration-200 data-[state=checked]:bg-primary disabled:cursor-default disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary`}
        {...rest}
      >
        <RadixSwitch.Thumb className={`block ${s.thumb} rounded-full bg-background shadow transition-transform duration-200 ease-out motion-reduce:transition-none`} />
      </RadixSwitch.Root>
    </span>
  );
}
