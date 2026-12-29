"use client";

import { forwardRef } from "react";

interface LogoProps extends React.ImgHTMLAttributes<HTMLImageElement> {
  size?: number | string;
}

/** Below this size the wordmark is unreadable, so only the heart is shown. */
const FULL_LOGO_MIN_SIZE = 64;

export const CareHubLogo = forwardRef<HTMLImageElement, LogoProps>(
  ({ size = 32, className = "", ...props }, ref) => (
    <img
      ref={ref}
      src={typeof size === 'number' && size < FULL_LOGO_MIN_SIZE ? "/carehub-mark.png" : "/carehub-logo.png"}
      alt="CareHub"
      width={typeof size === 'number' ? size : undefined}
      height={typeof size === 'number' ? size : undefined}
      className={`object-contain ${className}`}
      {...props}
    />
  )
);

CareHubLogo.displayName = "CareHubLogo";

export const CareHubLogoWithText = ({
  size = 24,
  className = "",
}: {
  size?: number | string;
  className?: string;
}) => (
  <div className={`flex items-center justify-center ${className}`}>
    <CareHubLogo size={size} className="text-primary" />
  </div>
);