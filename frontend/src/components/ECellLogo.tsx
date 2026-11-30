import { useState } from 'react';

interface ECellLogoProps {
  size?: 'sm' | 'md' | 'lg' | 'xl';
  variant?: 'banner' | 'icon';
  className?: string;
  showText?: boolean;
  lightText?: boolean;
}

export default function ECellLogo({
  size = 'md',
  variant = 'banner',
  className = '',
  showText = false,
  lightText = false,
}: ECellLogoProps) {
  const [imgError, setImgError] = useState(false);

  if (variant === 'banner') {
    const bannerHeights = {
      sm: 'h-6',
      md: 'h-8 sm:h-9',
      lg: 'h-11 sm:h-12',
      xl: 'h-14 sm:h-16',
    };

    return (
      <div className={`inline-flex items-center ${className}`}>
        <img
          src="/ecell-logo.png"
          alt="Entrepreneurship Cell, IIT Kharagpur"
          className={`${bannerHeights[size]} w-auto object-contain`}
          onError={() => setImgError(true)}
        />
      </div>
    );
  }

  // Icon fallback
  const sizeClasses = {
    sm: 'w-7 h-7',
    md: 'w-10 h-10',
    lg: 'w-14 h-14',
    xl: 'w-16 h-16',
  };

  return (
    <div className={`inline-flex items-center gap-2.5 ${className}`}>
      <div className={`${sizeClasses[size]} relative flex items-center justify-center shrink-0`}>
        {!imgError ? (
          <img
            src="/ecell-logo.png"
            alt="E-Cell IIT Kharagpur"
            className="w-full h-full object-contain"
            onError={() => setImgError(true)}
          />
        ) : (
          <div className="w-full h-full rounded-xl bg-slate-900 border border-slate-700 flex items-center justify-center text-white">
            <span className="font-bold text-sm text-blue-400">E</span>
          </div>
        )}
      </div>

      {showText && (
        <div className="leading-tight select-none">
          <div className={`font-bold tracking-tight text-sm flex items-center gap-1.5 ${lightText ? 'text-white' : 'text-slate-900'}`}>
            <span>E-CELL</span>
            <span className="text-[10px] bg-blue-500/20 text-blue-600 font-semibold px-1.5 py-0.2 rounded border border-blue-400/30">
              IIT KGP
            </span>
          </div>
          <div className={`text-[10px] tracking-wide font-medium ${lightText ? 'text-slate-400' : 'text-slate-500'}`}>
            Entrepreneurship Cell
          </div>
        </div>
      )}
    </div>
  );
}
