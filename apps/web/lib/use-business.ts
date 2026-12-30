'use client';
import { useQuery } from '@tanstack/react-query';
import { api } from './api';
import { formatMoney } from './billing-format';
import { normalizeTimeZone, todayInTimeZone } from './datetime';

/** Business currency/timezone (Settings). BDT/Asia-Dhaka defaults preserve shop behaviour. */
export function useBusiness() {
  const profile = useQuery({
    queryKey: ['business-profile'],
    queryFn: api.currentBusiness,
    staleTime: 60_000,
    retry: false,
  });
  const currency = profile.data?.settings?.currency === 'QAR' ? 'QAR' : 'BDT';
  const timezone = normalizeTimeZone(profile.data?.settings?.timezone);
  const isHomeRent =
    profile.data?.businessType?.code === 'HOME_RENT' || profile.data?.shopType === 'HOME_RENT';
  const loaded = !profile.isLoading;
  const money = (value: string | number | null | undefined) =>
    loaded ? formatMoney(value ?? 0, currency) : '—';
  return {
    profile,
    loaded,
    currency,
    timezone,
    isHomeRent,
    money,
    today: () => todayInTimeZone(timezone),
    currencySymbol: currency === 'QAR' ? 'QAR' : '৳',
    /** Swap the taka marker in an i18n label for the business currency, e.g. "Salary (৳)" → "Salary (QAR)". */
    currencyLabel: (label: string) =>
      currency === 'QAR' ? label.replace(/\(৳\)/g, '(QAR)').replace(/৳/g, 'QAR') : label,
  };
}
