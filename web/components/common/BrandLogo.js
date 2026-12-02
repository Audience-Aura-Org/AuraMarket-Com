"use client";

import { useBrandLogo } from '@/lib/brandLogo';

/** The Auradime logo, with the seasonal version when one is active. `as` lets callers use motion.img. */
export default function BrandLogo({ as: Tag = 'img', alt = 'Auradime', ...props }) {
  const src = useBrandLogo();
  return <Tag src={src} alt={alt} {...props} />;
}
