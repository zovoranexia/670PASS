'use client';

import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  BLOOD_TYPE_VALUES,
  PERSON_CATEGORY_VALUES,
  personCreateSchema,
  type PersonCreateInput,
} from '@670pass/shared';
import type { z } from 'zod';
import { Alert } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Field, Input, NativeSelect } from '@/components/ui/form-controls';
import { useEnumLabel } from '@/components/shared/common';
import { api } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { errorMessage, serverFieldErrors, useFieldError } from '@/lib/forms';
import { useDepartmentLabel, useDepartments } from '@/lib/queries';
import type { PersonDto } from '@/lib/types';

type FormInput = z.input<typeof personCreateSchema>;

function toDefaults(person?: PersonDto | null): FormInput {
  return {
    employeeOrMemberNo: person?.employeeOrMemberNo ?? '',
    fullName: person?.fullName ?? '',
    titleOrRank: person?.titleOrRank ?? '',
    departmentId: person?.department.id ?? '',
    category: person?.category ?? 'PERMANENT_STAFF',
    email: person?.email ?? '',
    phone: person?.phone ?? '',
    nationalIdNo: person?.nationalIdNo ?? '',
    bloodType: person?.bloodType as FormInput['bloodType'],
    emergencyContact: person?.emergencyContact ?? '',
    joinDate: person?.joinDate ?? '',
    contractEndDate: person?.contractEndDate ?? '',
  };
}

export function PersonFormDialog({
  open,
  onOpenChange,
  person,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Present when editing */
  person?: PersonDto | null;
  onSaved?: (person: PersonDto) => void;
}) {
  const t = useTranslations();
  const fieldError = useFieldError();
  const enumLabel = useEnumLabel();
  const deptLabel = useDepartmentLabel();
  const { can } = useAuth();
  const queryClient = useQueryClient();
  const departments = useDepartments();
  const [error, setError] = useState<string | null>(null);
  const editing = !!person;
  const canSensitive = can('person:read_sensitive');

  const form = useForm<FormInput, unknown, PersonCreateInput>({
    resolver: zodResolver(personCreateSchema),
    defaultValues: toDefaults(person),
  });
  const { errors, dirtyFields } = form.formState;

  useEffect(() => {
    if (open) {
      form.reset(toDefaults(person));
      setError(null);
    }
  }, [open, person, form]);

  const save = useMutation({
    mutationFn: (values: PersonCreateInput) => {
      const body: Record<string, unknown> = { ...values };
      // never wipe a national ID the user is not allowed to see
      if (editing && !canSensitive && !dirtyFields.nationalIdNo) delete body.nationalIdNo;
      return editing
        ? api.patch<PersonDto>(`/persons/${person!.id}`, body)
        : api.post<PersonDto>('/persons', body);
    },
    onSuccess: (saved) => {
      void queryClient.invalidateQueries({ queryKey: ['persons'] });
      void queryClient.invalidateQueries({ queryKey: ['person', saved.id] });
      toast.success(editing ? t('persons.updated') : t('persons.created'));
      onOpenChange(false);
      onSaved?.(saved);
    },
    onError: (e) => {
      for (const [path, message] of Object.entries(serverFieldErrors(e))) {
        form.setError(path as keyof FormInput, { message });
      }
      setError(errorMessage(e, t('common.error')));
    },
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="lg">
        <DialogHeader>
          <DialogTitle>{editing ? t('persons.edit') : t('persons.add')}</DialogTitle>
          <DialogDescription>
            {person ? person.employeeOrMemberNo : t('persons.title')}
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={form.handleSubmit((v) => save.mutate(v))} className="grid gap-4" noValidate>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field
              label={t('persons.fields.employeeOrMemberNo')}
              htmlFor="pf-no"
              error={fieldError(errors.employeeOrMemberNo)}
              required
            >
              <Input
                id="pf-no"
                aria-invalid={!!errors.employeeOrMemberNo}
                {...form.register('employeeOrMemberNo')}
              />
            </Field>
            <Field
              label={t('persons.fields.fullName')}
              htmlFor="pf-fullname"
              error={fieldError(errors.fullName)}
              required
            >
              <Input
                id="pf-fullname"
                aria-invalid={!!errors.fullName}
                {...form.register('fullName')}
              />
            </Field>
            <Field
              label={t('persons.fields.titleOrRank')}
              htmlFor="pf-title"
              error={fieldError(errors.titleOrRank)}
            >
              <Input id="pf-title" {...form.register('titleOrRank')} />
            </Field>
            <Field
              label={t('persons.fields.department')}
              htmlFor="pf-dept"
              error={fieldError(errors.departmentId)}
              required
            >
              <NativeSelect
                id="pf-dept"
                aria-invalid={!!errors.departmentId}
                {...form.register('departmentId')}
              >
                <option value="">—</option>
                {departments.data?.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.code} · {deptLabel(d)}
                  </option>
                ))}
              </NativeSelect>
            </Field>
            <Field
              label={t('persons.fields.category')}
              htmlFor="pf-cat"
              error={fieldError(errors.category)}
              required
            >
              <NativeSelect id="pf-cat" {...form.register('category')}>
                {PERSON_CATEGORY_VALUES.map((c) => (
                  <option key={c} value={c}>
                    {enumLabel('personCategory', c)}
                  </option>
                ))}
              </NativeSelect>
            </Field>
            <Field
              label={t('persons.fields.bloodType')}
              htmlFor="pf-blood"
              error={fieldError(errors.bloodType)}
            >
              <NativeSelect
                id="pf-blood"
                {...form.register('bloodType', { setValueAs: (v) => (v === '' ? null : v) })}
              >
                <option value="">—</option>
                {BLOOD_TYPE_VALUES.map((b) => (
                  <option key={b} value={b}>
                    {b}
                  </option>
                ))}
              </NativeSelect>
            </Field>
            <Field
              label={t('persons.fields.email')}
              htmlFor="pf-email"
              error={fieldError(errors.email)}
            >
              <Input id="pf-email" type="email" autoComplete="off" {...form.register('email')} />
            </Field>
            <Field
              label={t('persons.fields.phone')}
              htmlFor="pf-phone"
              error={fieldError(errors.phone)}
            >
              <Input id="pf-phone" type="tel" autoComplete="off" {...form.register('phone')} />
            </Field>
            <Field
              label={t('persons.fields.nationalIdNo')}
              htmlFor="pf-nid"
              hint={
                editing && person?.hasNationalId && !canSensitive
                  ? t('persons.sensitiveHidden')
                  : undefined
              }
              error={fieldError(errors.nationalIdNo)}
            >
              <Input
                id="pf-nid"
                autoComplete="off"
                placeholder={
                  editing && person?.hasNationalId && !canSensitive ? '••••••••' : undefined
                }
                {...form.register('nationalIdNo')}
              />
            </Field>
            <Field
              label={t('persons.fields.emergencyContact')}
              htmlFor="pf-emerg"
              error={fieldError(errors.emergencyContact)}
            >
              <Input id="pf-emerg" {...form.register('emergencyContact')} />
            </Field>
            <Field
              label={t('persons.fields.joinDate')}
              htmlFor="pf-join"
              error={fieldError(errors.joinDate)}
            >
              <Input
                id="pf-join"
                type="date"
                {...form.register('joinDate', { setValueAs: (v) => (v === '' ? null : v) })}
              />
            </Field>
            <Field
              label={t('persons.fields.contractEndDate')}
              htmlFor="pf-end"
              error={fieldError(errors.contractEndDate)}
            >
              <Input
                id="pf-end"
                type="date"
                {...form.register('contractEndDate', { setValueAs: (v) => (v === '' ? null : v) })}
              />
            </Field>
          </div>
          {error && <Alert tone="danger">{error}</Alert>}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              {t('common.cancel')}
            </Button>
            <Button type="submit" loading={save.isPending}>
              {t('common.save')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
