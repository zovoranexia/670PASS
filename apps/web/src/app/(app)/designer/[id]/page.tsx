'use client';

import { useParams } from 'next/navigation';
import { RequirePermission } from '@/components/shared/require-permission';
import { DesignerEditor } from '@/features/designer/designer-editor';

export default function DesignerEditorPage() {
  const params = useParams<{ id: string }>();
  return (
    <RequirePermission any={['template:manage']}>
      <DesignerEditor templateId={params.id} />
    </RequirePermission>
  );
}
