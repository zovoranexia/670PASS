'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { useQuery } from '@tanstack/react-query';
import { Search, X } from 'lucide-react';
import { Input } from '@/components/ui/form-controls';
import { Button } from '@/components/ui/button';
import { AuthImage, PersonStatusBadge, useDebounced } from '@/components/shared/common';
import { api } from '@/lib/api';
import { qs } from '@/lib/utils';
import type { Paginated, PersonDto } from '@/lib/types';

export function PersonAvatar({
  person,
  className = 'size-10',
}: {
  person: Pick<PersonDto, 'id' | 'fullName' | 'hasPhoto' | 'updatedAt'>;
  className?: string;
}) {
  return (
    <AuthImage
      path={
        person.hasPhoto
          ? `/persons/${person.id}/photo?size=thumb&v=${encodeURIComponent(person.updatedAt)}`
          : null
      }
      alt={person.fullName}
      className={`${className} shrink-0 rounded-full object-cover`}
    />
  );
}

/** Search-as-you-type picker. `selected` is shown as a chip with a clear button. */
export function PersonPicker({
  selected,
  onSelect,
  onClear,
  statusFilter,
  autoFocus,
}: {
  selected?: PersonDto | null;
  onSelect: (person: PersonDto) => void;
  onClear?: () => void;
  statusFilter?: string;
  autoFocus?: boolean;
}) {
  const t = useTranslations();
  const [text, setText] = useState('');
  const search = useDebounced(text.trim(), 250);
  const query = useQuery({
    queryKey: ['persons', 'picker', search, statusFilter],
    queryFn: () =>
      api.get<Paginated<PersonDto>>(`/persons${qs({ search, status: statusFilter, pageSize: 8 })}`),
    enabled: !selected && search.length >= 1,
  });

  if (selected) {
    return (
      <div className="flex items-center gap-3 rounded-lg border bg-card p-3">
        <PersonAvatar person={selected} className="size-12" />
        <div className="min-w-0 flex-1">
          <p className="truncate font-medium">{selected.fullName}</p>
          <p className="truncate text-xs text-muted-foreground">
            {selected.employeeOrMemberNo} · {selected.department.name}
          </p>
        </div>
        {onClear && (
          <Button variant="ghost" size="icon-sm" onClick={onClear} aria-label={t('common.clear')}>
            <X />
          </Button>
        )}
      </div>
    );
  }

  return (
    <div className="grid gap-2">
      <div className="relative">
        <Search className="pointer-events-none absolute start-3 top-2.5 size-4 text-muted-foreground" />
        <Input
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder={t('common.searchPlaceholder')}
          className="ps-9"
          autoFocus={autoFocus}
          aria-label={t('common.search')}
        />
      </div>
      {search && (
        <ul className="max-h-72 divide-y overflow-y-auto rounded-lg border bg-card">
          {query.isPending && (
            <li className="p-3 text-sm text-muted-foreground">{t('app.loading')}</li>
          )}
          {query.data?.items.length === 0 && (
            <li className="p-3 text-sm text-muted-foreground">{t('persons.empty')}</li>
          )}
          {query.data?.items.map((p) => (
            <li key={p.id}>
              <button
                type="button"
                onClick={() => onSelect(p)}
                className="flex w-full items-center gap-3 p-2.5 text-start hover:bg-accent"
              >
                <PersonAvatar person={p} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium">{p.fullName}</span>
                  <span className="block truncate text-xs text-muted-foreground">
                    {p.employeeOrMemberNo} · {p.department.name}
                  </span>
                </span>
                <PersonStatusBadge status={p.status} />
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
