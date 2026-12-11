import type { SVGProps } from "react";

export function T3Wordmark(props: SVGProps<SVGSVGElement>) {
  return (
    <svg {...props} viewBox="12 12 40 40" xmlns="http://www.w3.org/2000/svg">
      <path
        d="M12 30 26 16h16L22 36l4 4-6 6-8-8ZM52 34 38 48H22l20-20-4-4 6-6 8 8Z"
        fill="currentColor"
      />
    </svg>
  );
}
