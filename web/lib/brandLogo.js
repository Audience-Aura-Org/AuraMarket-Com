import { useSyncExternalStore } from 'react';

export const DEFAULT_LOGO = '/icon-512.png';
export const CHRISTMAS_LOGO = '/icon-christmas.png';
// The snow-globe logo is switched off: the normal logo all year. Set to true to bring it back.
export const SEASONAL_LOGO_ON = false;

/** 1 December to 6 January (Epiphany): the snow-globe logo. */
export const isChristmasSeason = (date = new Date()) => {
  const month = date.getMonth();
  const day = date.getDate();
  return (month === 11 && day >= 1) || (month === 0 && day <= 6);
};

export const seasonalLogo = (date = new Date(), on = SEASONAL_LOGO_ON) => (on && isChristmasSeason(date) ? CHRISTMAS_LOGO : DEFAULT_LOGO);

const noSubscribe = () => () => {};

/**
 * Logo for today. Pages are pre-rendered at build time, so the server snapshot is
 * always the normal logo and the browser swaps in the seasonal one right after
 * hydration, with no mismatch.
 */
export const useBrandLogo = () => useSyncExternalStore(noSubscribe, () => seasonalLogo(), () => DEFAULT_LOGO);
