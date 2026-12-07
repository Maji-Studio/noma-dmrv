import { NOMA_MARK_PATH, NOMA_MARK_VIEWBOX } from "@/lib/noma-mark";

/**
 * The noma mark (NO / MA cut out of a solid square); the path lives in @/lib/noma-mark.
 * Fills with currentColor, so set the colour on the element or its parent. Decorative by
 * default; pass `title` when the mark is the only thing naming noma.
 */
interface NomaLogoProps {
  className?: string;
  title?: string;
}

export function NomaLogo({ className, title }: NomaLogoProps) {
  return (
    <svg
      viewBox={NOMA_MARK_VIEWBOX}
      fill="currentColor"
      className={className}
      role={title ? "img" : undefined}
      aria-hidden={title ? undefined : true}
      aria-label={title}
      focusable="false"
    >
      <path d={NOMA_MARK_PATH} />
    </svg>
  );
}
