import React from 'react';
import { assetUrl } from '../assetUrl';

interface CardBackProps {
  size?: 'xs' | 'sm' | 'md' | 'lg';
  className?: string;
  style?: React.CSSProperties;
}

const SIZE_CLASSES: Record<'xs' | 'sm' | 'md' | 'lg', string> = {
  xs: 'w-9 h-[52px] rounded-[5px]',
  sm: 'w-14 h-20 rounded-md',
  md: 'w-[106px] h-[152px] rounded-[13px]',
  lg: 'w-[126px] h-[180px] rounded-[15px]',
};

export const CardBack: React.FC<CardBackProps> = ({ size = 'md', className = '', style }) => {
  return (
    <div
      style={style}
      className={`relative overflow-hidden select-none border border-amber-300/60 bg-[#0d1636] shadow-[0_6px_16px_rgba(0,0,0,0.48)] ${SIZE_CLASSES[size]} ${className}`}
    >
      <img
        src={assetUrl('assets/card-back.jpg')}
        alt="card back"
        draggable={false}
        className="w-full h-full object-cover pointer-events-none"
      />
      <div className="absolute inset-0 bg-gradient-to-tr from-transparent via-white/5 to-amber-200/15 pointer-events-none" />
    </div>
  );
};
