import {
  BRAND,
  designDocumentSchema,
  type DesignDocument,
  type PersonCategory,
} from '@670pass/shared';

/**
 * Sample CR80 templates. All geometry is in millimetres on the trimmed card
 * (landscape 85.6 x 53.98, portrait 53.98 x 85.6). Everything is run through
 * `designDocumentSchema` so schema defaults are filled in and bad geometry fails the seed.
 */

type Layer = Record<string, unknown> & { id: string; type: string };

const WHITE = '#FFFFFF';

const text = (
  id: string,
  value: string,
  x: number,
  y: number,
  w: number,
  h: number,
  extra: Record<string, unknown> = {},
): Layer => ({ id, type: 'text', text: value, xMm: x, yMm: y, widthMm: w, heightMm: h, ...extra });

const rect = (id: string, x: number, y: number, w: number, h: number, fill: string): Layer => ({
  id,
  type: 'shape',
  shape: 'rect',
  fill,
  xMm: x,
  yMm: y,
  widthMm: w,
  heightMm: h,
});

export interface SampleTemplate {
  name: string;
  category: PersonCategory;
  orientation: 'LANDSCAPE' | 'PORTRAIT';
  isDefault: boolean;
  front: DesignDocument;
  back: DesignDocument;
}

function landscape(options: {
  headerColor: string;
  headerText: string;
  accent: string;
  tag?: string;
}): {
  front: DesignDocument;
  back: DesignDocument;
} {
  const { headerColor, headerText, accent } = options;
  const front = designDocumentSchema.parse({
    layers: [
      rect('header', 0, 0, 85.6, 12, headerColor),
      rect('accent-line', 0, 12, 85.6, 1.2, accent),
      text('org', '{{orgName}}', 4, 3.2, 62, 6, {
        fontSizePt: 8,
        fontWeight: 700,
        color: headerText,
        verticalAlign: 'middle',
        uppercase: true,
      }),
      ...(options.tag
        ? [
            text('tag', options.tag, 62, 3.2, 20, 6, {
              fontSizePt: 7,
              fontWeight: 700,
              color: headerText,
              align: 'right',
              verticalAlign: 'middle',
            }),
          ]
        : []),
      {
        id: 'photo',
        type: 'photo',
        shape: 'rounded-rect',
        cornerRadiusMm: 2,
        borderColor: headerColor,
        borderWidthMm: 0.4,
        xMm: 5,
        yMm: 17,
        widthMm: 24,
        heightMm: 31,
      },
      text('name', '{{fullName}}', 33, 17, 49, 9, {
        fontSizePt: 11,
        fontWeight: 700,
        color: headerColor,
        verticalAlign: 'middle',
        autoShrink: true,
      }),
      text('title', '{{titleOrRank}}', 33, 26.5, 49, 5, { fontSizePt: 8, color: BRAND.mutedText }),
      text('dept', '{{department}}', 33, 32, 49, 5, { fontSizePt: 8, color: BRAND.mutedText }),
      text('number', '{{employeeOrMemberNo}}', 33, 38, 49, 5, {
        fontSizePt: 9,
        fontWeight: 700,
        color: '#111111',
      }),
      text('expiry', 'VALID UNTIL {{expiryDate}}', 33, 44, 49, 4, {
        fontSizePt: 6.5,
        color: BRAND.mutedText,
      }),
    ],
  });

  const back = designDocumentSchema.parse({
    layers: [
      rect('band', 0, 0, 85.6, 4, headerColor),
      { id: 'qr', type: 'qr', errorCorrection: 'M', xMm: 5, yMm: 8, widthMm: 26, heightMm: 26 },
      {
        id: 'signature',
        type: 'signature',
        borderColor: BRAND.muted,
        xMm: 36,
        yMm: 9,
        widthMm: 44,
        heightMm: 12,
      },
      text('signature-label', 'AUTHORISED SIGNATURE', 36, 21.5, 44, 3, {
        fontSizePt: 5,
        color: BRAND.mutedText,
      }),
      text('return', 'If found, please return to {{orgName}}.', 36, 26, 44, 8, {
        fontSizePt: 6,
        color: '#111111',
      }),
      {
        id: 'barcode',
        type: 'barcode',
        value: '{{cardSerialNo}}',
        xMm: 5,
        yMm: 38,
        widthMm: 46,
        heightMm: 10,
      },
      text('serial', '{{cardSerialNo}}', 56, 39, 26, 5, {
        fontSizePt: 6.5,
        fontWeight: 600,
        color: '#111111',
        align: 'right',
      }),
      text('issued', 'ISSUED {{issueDate}}', 56, 44, 26, 4, {
        fontSizePt: 5.5,
        color: BRAND.mutedText,
        align: 'right',
      }),
      rect('foot', 0, 51.98, 85.6, 2, accent),
    ],
  });
  return { front, back };
}

function portraitVisitor(): { front: DesignDocument; back: DesignDocument } {
  const front = designDocumentSchema.parse({
    layers: [
      rect('header', 0, 0, 53.98, 14, '#2E5058'),
      rect('accent-line', 0, 14, 53.98, 1.4, BRAND.accent),
      text('org', '{{orgName}}', 4, 3, 46, 8, {
        fontSizePt: 8,
        fontWeight: 700,
        color: WHITE,
        align: 'center',
        verticalAlign: 'middle',
        uppercase: true,
      }),
      {
        id: 'photo',
        type: 'photo',
        shape: 'circle',
        borderColor: BRAND.accent,
        borderWidthMm: 0.6,
        xMm: 13.99,
        yMm: 20,
        widthMm: 26,
        heightMm: 26,
      },
      text('name', '{{fullName}}', 4, 50, 46, 9, {
        fontSizePt: 11,
        fontWeight: 700,
        color: '#2E5058',
        align: 'center',
        verticalAlign: 'middle',
        autoShrink: true,
      }),
      text('dept', '{{department}}', 4, 59.5, 46, 5, {
        fontSizePt: 8,
        color: BRAND.mutedText,
        align: 'center',
      }),
      rect('visitor-band', 0, 68, 53.98, 10, BRAND.accent),
      text('visitor', 'VISITOR', 0, 68, 53.98, 10, {
        fontSizePt: 14,
        fontWeight: 700,
        color: WHITE,
        align: 'center',
        verticalAlign: 'middle',
        letterSpacingPt: 2,
      }),
      text('expiry', 'VALID UNTIL {{expiryDate}}', 4, 79, 46, 4, {
        fontSizePt: 6,
        color: BRAND.mutedText,
        align: 'center',
      }),
    ],
  });
  const back = designDocumentSchema.parse({
    layers: [
      rect('band', 0, 0, 53.98, 4, '#2E5058'),
      {
        id: 'qr',
        type: 'qr',
        errorCorrection: 'M',
        xMm: 13.99,
        yMm: 10,
        widthMm: 26,
        heightMm: 26,
      },
      text(
        'rules',
        'This pass must be worn visibly at all times and returned at reception.',
        5,
        40,
        44,
        14,
        {
          fontSizePt: 6.5,
          color: '#111111',
          align: 'center',
        },
      ),
      {
        id: 'barcode',
        type: 'barcode',
        value: '{{cardSerialNo}}',
        xMm: 5,
        yMm: 60,
        widthMm: 44,
        heightMm: 12,
      },
      text('serial', '{{cardSerialNo}}', 5, 73, 44, 4, {
        fontSizePt: 6.5,
        color: '#111111',
        align: 'center',
      }),
    ],
  });
  return { front, back };
}

export function buildSampleTemplates(): SampleTemplate[] {
  return [
    {
      name: 'Staff Card (Permanent)',
      category: 'PERMANENT_STAFF',
      orientation: 'LANDSCAPE',
      isDefault: true,
      ...landscape({
        headerColor: BRAND.primary,
        headerText: WHITE,
        accent: BRAND.accent,
        tag: 'STAFF',
      }),
    },
    {
      name: 'Staff Card (Contract)',
      category: 'CONTRACT',
      orientation: 'LANDSCAPE',
      isDefault: true,
      ...landscape({
        headerColor: '#2E5058',
        headerText: WHITE,
        accent: BRAND.accent,
        tag: 'CONTRACT',
      }),
    },
    {
      name: 'Member Card',
      category: 'MEMBER',
      orientation: 'LANDSCAPE',
      isDefault: true,
      ...landscape({
        headerColor: '#1F6F8B',
        headerText: WHITE,
        accent: BRAND.accent,
        tag: 'MEMBER',
      }),
    },
    {
      name: 'VIP Card',
      category: 'VIP',
      orientation: 'LANDSCAPE',
      isDefault: true,
      ...landscape({
        headerColor: '#1B1B1B',
        headerText: '#E6C36A',
        accent: '#C9A227',
        tag: 'VIP',
      }),
    },
    {
      name: 'Visitor Pass',
      category: 'VISITOR',
      orientation: 'PORTRAIT',
      isDefault: true,
      ...portraitVisitor(),
    },
  ];
}
