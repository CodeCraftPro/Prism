'use client';

import React from 'react';
import { DirectionProvider } from '@base-ui/react/direction-provider';
import { SoundEffects } from '@/components/ui/sound';

export function Providers({ children }: { children: React.ReactNode }) {
  return (
    <DirectionProvider direction="ltr">
      <SoundEffects>{children}</SoundEffects>
    </DirectionProvider>
  );
}
