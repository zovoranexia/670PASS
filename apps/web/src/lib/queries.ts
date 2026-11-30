'use client';

import { useCallback } from 'react';
import { useLocale } from 'next-intl';
import { useQuery } from '@tanstack/react-query';
import type { Locale } from '@670pass/i18n';
import { api } from './api';
import { useAuth } from './auth';
import type { DepartmentDto, TemplateSummary } from './types';

export function useDepartments() {
  const { can } = useAuth();
  return useQuery({
    queryKey: ['departments'],
    queryFn: () => api.get<DepartmentDto[]>('/departments'),
    enabled: can('department:read'),
    staleTime: 60_000,
  });
}

/** Department name in the UI language when a localised name exists. */
export function useDepartmentLabel() {
  const locale = useLocale() as Locale;
  return useCallback(
    (d: Pick<DepartmentDto, 'name' | 'names'>) => d.names?.[locale]?.trim() || d.name,
    [locale],
  );
}

export function useTemplates() {
  const { can } = useAuth();
  return useQuery({
    queryKey: ['templates'],
    queryFn: () => api.get<TemplateSummary[]>('/templates'),
    enabled: can('template:read'),
    staleTime: 30_000,
  });
}
