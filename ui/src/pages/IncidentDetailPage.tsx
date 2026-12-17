import React, { useState } from 'react';
import { colors, fontFamily, severityColor } from '../theme';
import { WidgetShell, IncidentProvenance } from '../components/WidgetShell';
import { CardHeader, StatTile } from '../components/primitives';
import { StatusBanner } from '../components/StatusBanner';
import { TrajectoryCurve } from '../components/TrajectoryCurve';
import { BYOKDecryptPanel } from '../components/BYOKDecryptPanel';
import type { HybridEnvelope } from '../utils/byokDecrypt';

const isHybridEnvelope = (value: unknown): value is HybridEnvelope =>
  typeof value === 'object'
  && value !== null
  && (value as { scheme?: unknown }).scheme === 'TLQ-HYBRID-RSA-OAEP-AES-256-GCM-v1';

interface IncidentDecision {
  action: string;
  reason_code?: string | null;
  reason_comment?: string | HybridEnvelope | null;
  moderator_external_id?: string | null;
  actor_type?: string;
  relayed_by?: string | null;
  decided_at?: string | null;
}

interface IncidentDetail {
  id: string;
  risk_category: string;
  risk_level: string;
  confidence_score: number | null;
  detected_patterns: string[];
  emotional_indicators?: string[];
  recommended_actions?: string[];
  platform: string | null;
  language: string | null;
  source: string;
  file_id: string | null;
  status: string;
  external_id: string | null;
  customer_id: string | null;
  created_at: string;
  summary: string | Record<string, unknown> | null;
  metadata?: string | Record<string, unknown> | null;
  source_data?: Record<string, unknown> | null;
  visual_categories?: string[] | null;
  visual_severity?: string | null;
  visual_confidence?: number | null;
  contains_text?: boolean | null;
  contains_faces?: boolean | null;
  review?: IncidentDecision | null;
  review_history?: IncidentDecision[];
  message_analysis?: Array<{
    message_index: number;
    risk_score: number;
    flags: string[];
  }> | null;
  _e2e_envelope_fields?: string[];
}

interface Props { data: { result: IncidentDetail } }

function MetaRow({ label, value, code }: { label: string; value: React.ReactNode; code?: boolean }) {
  return (
    <>
      <div style={{ color: colors.text.muted, fontSize: 11 }}>{label}</div>
      <div style={{ fontSize: 12, color: colors.text.primary, fontFamily: code ? 'monospace' : undefined, wordBreak: code ? 'break-all' : undefined }}>{value ?? '—'}</div>
    </>
  );
}

function Chip({ children, color }: { children: React.ReactNode; color?: string }) {
  const c = color ?? colors.brand.primaryLight;
  return (
    <span
      style={{
        display: 'inline-block',
        padding: '2px 8px',
        borderRadius: 6,
        fontSize: 10,
        fontWeight: 500,
        background: `${c}22`,
        color: c,
        border: `1px solid ${c}55`,
        marginRight: 4,
        marginBottom: 4,
      }}
    >
      {children}
    </span>
  );
}

export function IncidentDetailPage({ data }: Props) {
  const i = data.result;
  const sev = severityColor(i.risk_level);
  const envelopeFields = i._e2e_envelope_fields ?? [];
  const decisions = i.review_history?.length ? i.review_history : i.review ? [i.review] : [];
  // V3.15.7 — local decryption results (CryptoKey-based; never persisted).
  // Keyed by field name; value is the plaintext UTF-8 returned by the
  // BYOKDecryptPanel after a successful Web Crypto round-trip.
  const [localDecrypted, setLocalDecrypted] = useState<Partial<Record<'summary' | 'metadata' | 'source_data' | 'review_comment', string>>>({});

  const envelopes: Array<{ field: 'summary' | 'metadata' | 'source_data' | 'review_comment'; envelope: HybridEnvelope }> = [];
  if (isHybridEnvelope(i.summary)) envelopes.push({ field: 'summary', envelope: i.summary });
  if (isHybridEnvelope(i.metadata)) envelopes.push({ field: 'metadata', envelope: i.metadata });
  if (isHybridEnvelope(i.source_data)) envelopes.push({ field: 'source_data', envelope: i.source_data });
  // At most one comment is an envelope: the API keeps only its latest review's.
  const encryptedComment = decisions.map((d) => d.reason_comment).find(isHybridEnvelope);
  if (encryptedComment) envelopes.push({ field: 'review_comment', envelope: encryptedComment });

  const renderField = (fieldName: 'summary' | 'metadata', value: string | Record<string, unknown> | null | undefined) => {
    // V3.15.7: a locally-decrypted plaintext for this field takes priority.
    // The BYOKDecryptPanel writes here via onDecrypted after a successful
    // Web Crypto round-trip — no network round-trip, no private key egress.
    const decrypted = localDecrypted[fieldName];
    if (decrypted !== undefined) {
      // Try to parse JSON for `metadata`/`source_data`; fall back to string.
      let display: React.ReactNode = decrypted;
      if (fieldName === 'metadata') {
        try {
          const parsed = JSON.parse(decrypted);
          display = (
            <pre style={{ fontSize: 10, background: colors.bg.tertiary, padding: 8, borderRadius: 6, overflowX: 'auto', maxHeight: 200 }}>
              {JSON.stringify(parsed, null, 2)}
            </pre>
          );
        } catch {
          display = <span style={{ whiteSpace: 'pre-wrap' }}>{decrypted}</span>;
        }
      } else {
        display = <span style={{ whiteSpace: 'pre-wrap' }}>{decrypted}</span>;
      }
      return (
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 10, color: colors.severity.safe, marginBottom: 6, fontWeight: 600 }}>
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
              <polyline points="20 6 9 17 4 12" />
            </svg>
            Decrypted locally in your browser
          </div>
          <div style={{ fontSize: 12, color: colors.text.primary, lineHeight: 1.6 }}>{display}</div>
        </div>
      );
    }
    if (envelopeFields.includes(fieldName)) {
      return (
        <div style={{ padding: '10px 12px', background: `${colors.severity.medium}11`, border: `1px dashed ${colors.severity.medium}66`, borderRadius: 8, fontSize: 11, color: colors.text.secondary }}>
          🔒 <strong>Encrypted under your customer-controlled key.</strong> Tuteliq cannot read this field. Use the panel below to decrypt locally with your RSA private key — the key never leaves your browser.
        </div>
      );
    }
    if (typeof value === 'string') {
      return <div style={{ fontSize: 12, color: colors.text.primary, lineHeight: 1.6, whiteSpace: 'pre-wrap' }}>{value}</div>;
    }
    if (value == null) return <div style={{ color: colors.text.muted, fontSize: 11 }}>—</div>;
    return (
      <pre style={{ fontSize: 10, background: colors.bg.tertiary, padding: 8, borderRadius: 6, overflowX: 'auto', maxHeight: 200 }}>
        {JSON.stringify(value, null, 2)}
      </pre>
    );
  };

  return (
    <WidgetShell tool="get_incident" footerNote={<IncidentProvenance incidentId={i.id} />}>
      <CardHeader
        title={i.risk_category}
        subtitle={`Incident ${i.id}`}
        icon={
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <path
              d="M12 9v4M12 17h.01M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"
              stroke={colors.teal.base}
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        }
      />

      <StatusBanner
        level={i.risk_level}
        // Capitalise only the level. A blanket `textTransform: capitalize`
        // on the banner renders "Critical Severity".
        title={`${i.risk_level.charAt(0).toUpperCase()}${i.risk_level.slice(1)} severity`}
        subtitle={i.risk_category.replace(/_/g, ' ')}
        style={{ marginBottom: 16 }}
      />

      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))',
          gap: 14,
          marginBottom: 20,
        }}
      >
        <StatTile label="Severity" value={i.risk_level} accent={sev} />
        {i.confidence_score != null && (
          <StatTile label="Confidence" value={`${(i.confidence_score * 100).toFixed(0)}%`} />
        )}
        <StatTile label="Status" value={i.status} />
      </div>

      {/* V3.15.7 — BYOK decrypt panel. Surfaces right under the severity
          banner when any field is a hybrid envelope, so the moderator's
          first action ("decrypt locally") is one click away rather than
          buried under a wall of metadata. The "decryption happens in your
          browser" promise is delivered at the moment of pasting, not after. */}
      {envelopes.length > 0 && (
        <BYOKDecryptPanel
          envelopes={envelopes}
          onDecrypted={(field, plaintext) => {
            setLocalDecrypted(prev => ({ ...prev, [field]: plaintext }));
          }}
        />
      )}

      {/* V3.15.6 — Trajectory curve renders ABOVE the summary because it's
          the hero element: a 0.1 → 0.9 risk ramp tells the moderator the
          story of the conversation in three seconds in a way prose can't. */}
      {Array.isArray(i.message_analysis) && i.message_analysis.length > 1 && (
        <TrajectoryCurve entries={i.message_analysis} incidentFlags={i.detected_patterns} />
      )}

      {/* Summary */}
      <div style={{ background: '#fff', border: `1px solid ${colors.border}`, borderRadius: 12, padding: '12px 14px', marginBottom: 10 }}>
        <div style={{ fontSize: 11, fontWeight: 600, color: colors.text.muted, textTransform: 'uppercase', letterSpacing: 0.4, marginBottom: 8 }}>
          Summary
        </div>
        {renderField('summary', i.summary)}
      </div>

      {/* Metadata grid */}
      <div style={{ background: '#fff', border: `1px solid ${colors.border}`, borderRadius: 12, padding: '12px 14px', marginBottom: 10 }}>
        <div style={{ fontSize: 11, fontWeight: 600, color: colors.text.muted, textTransform: 'uppercase', letterSpacing: 0.4, marginBottom: 8 }}>
          Details
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: '120px 1fr', gap: '6px 16px', alignItems: 'baseline' }}>
          <MetaRow label="Created" value={new Date(i.created_at).toISOString().replace('T', ' ').slice(0, 19) + ' UTC'} />
          <MetaRow label="Source" value={i.source} />
          {i.platform && <MetaRow label="Platform" value={i.platform} />}
          {i.language && <MetaRow label="Language" value={i.language} />}
          {i.file_id && <MetaRow label="File ID" value={i.file_id} code />}
          {i.external_id && <MetaRow label="External ID" value={i.external_id} code />}
          {i.customer_id && <MetaRow label="Customer ID" value={i.customer_id} code />}
        </div>
      </div>

      {/* Detected patterns */}
      {i.detected_patterns.length > 0 && (
        <div style={{ background: '#fff', border: `1px solid ${colors.border}`, borderRadius: 12, padding: '12px 14px', marginBottom: 10 }}>
          <div style={{ fontSize: 11, fontWeight: 600, color: colors.text.muted, textTransform: 'uppercase', letterSpacing: 0.4, marginBottom: 8 }}>
            Detected Patterns
          </div>
          <div>{i.detected_patterns.map(p => <Chip key={p} color={sev}>{p}</Chip>)}</div>
        </div>
      )}

      {/* Recommended actions */}
      {i.recommended_actions && i.recommended_actions.length > 0 && (
        <div style={{ background: '#fff', border: `1px solid ${colors.border}`, borderRadius: 12, padding: '12px 14px', marginBottom: 10 }}>
          <div style={{ fontSize: 11, fontWeight: 600, color: colors.text.muted, textTransform: 'uppercase', letterSpacing: 0.4, marginBottom: 8 }}>
            Recommended Actions
          </div>
          <div>{i.recommended_actions.map(a => <Chip key={a} color={colors.brand.primaryLight}>{a}</Chip>)}</div>
        </div>
      )}

      {/* Vision summary (image/video incidents) */}
      {(i.visual_categories?.length || i.visual_severity || i.contains_text != null) && (
        <div style={{ background: '#fff', border: `1px solid ${colors.border}`, borderRadius: 12, padding: '12px 14px', marginBottom: 10 }}>
          <div style={{ fontSize: 11, fontWeight: 600, color: colors.text.muted, textTransform: 'uppercase', letterSpacing: 0.4, marginBottom: 8 }}>
            Vision Signals
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: '120px 1fr', gap: '6px 16px' }}>
            {i.visual_severity && <MetaRow label="Visual severity" value={i.visual_severity} />}
            {i.visual_confidence != null && <MetaRow label="Visual confidence" value={`${(i.visual_confidence * 100).toFixed(0)}%`} />}
            {i.contains_text != null && <MetaRow label="Contains text" value={i.contains_text ? 'yes' : 'no'} />}
            {i.contains_faces != null && <MetaRow label="Contains faces" value={i.contains_faces ? 'yes' : 'no'} />}
          </div>
          {i.visual_categories && i.visual_categories.length > 0 && (
            <div style={{ marginTop: 8 }}>{i.visual_categories.map(c => <Chip key={c}>{c}</Chip>)}</div>
          )}
        </div>
      )}

      {/* Metadata field (may be hybrid envelope) */}
      {(i.metadata !== undefined && i.metadata !== null) && (
        <div style={{ background: '#fff', border: `1px solid ${colors.border}`, borderRadius: 12, padding: '12px 14px', marginBottom: 10 }}>
          <div style={{ fontSize: 11, fontWeight: 600, color: colors.text.muted, textTransform: 'uppercase', letterSpacing: 0.4, marginBottom: 8 }}>
            Metadata
          </div>
          {renderField('metadata', i.metadata)}
        </div>
      )}

      {/* Source data (non-content metadata only — V3.15.4 no-user-content enforcement) */}
      {i.source_data && Object.keys(i.source_data).length > 0 && (
        <div style={{ background: '#fff', border: `1px solid ${colors.border}`, borderRadius: 12, padding: '12px 14px', marginBottom: 10 }}>
          <div style={{ fontSize: 11, fontWeight: 600, color: colors.text.muted, textTransform: 'uppercase', letterSpacing: 0.4, marginBottom: 8 }}>
            Source Metadata <span style={{ fontWeight: 400, textTransform: 'none', letterSpacing: 0, color: colors.text.muted }}>(non-content only)</span>
          </div>
          <pre style={{ fontSize: 10, background: colors.bg.tertiary, padding: 8, borderRadius: 6, overflowX: 'auto' }}>
            {JSON.stringify(i.source_data, null, 2)}
          </pre>
        </div>
      )}

      {/* Moderator decisions, newest first */}
      {decisions.length > 0 && (
        <div style={{ background: '#fff', border: `1px solid ${colors.border}`, borderRadius: 12, padding: '12px 14px', marginBottom: 10 }}>
          <div style={{ fontSize: 11, fontWeight: 600, color: colors.text.muted, textTransform: 'uppercase', letterSpacing: 0.4, marginBottom: 8 }}>
            Moderator Decisions
          </div>
          {decisions.map((d, n) => (
            <div key={n} style={{ display: 'grid', gridTemplateColumns: '120px 1fr', gap: '6px 16px', ...(n > 0 && { marginTop: 10, paddingTop: 10, borderTop: `1px solid ${colors.border}` }) }}>
              <MetaRow label="Decision" value={d.action} />
              <MetaRow label="Reason" value={d.reason_code?.replace(/_/g, ' ')} />
              {d.reason_comment && (
                <MetaRow
                  label="Comment"
                  value={typeof d.reason_comment === 'string' || localDecrypted.review_comment !== undefined
                    ? <span style={{ whiteSpace: 'pre-wrap' }}>{typeof d.reason_comment === 'string' ? d.reason_comment : localDecrypted.review_comment}</span>
                    : '🔒 Encrypted under your customer-controlled key'}
                />
              )}
              {d.moderator_external_id && <MetaRow label="Moderator" value={`${d.moderator_external_id}${d.actor_type ? ` (${d.actor_type})` : ''}${d.relayed_by ? ` via ${d.relayed_by}` : ''}`} />}
              {d.decided_at && <MetaRow label="Decided at" value={new Date(d.decided_at).toISOString().replace('T', ' ').slice(0, 19) + ' UTC'} />}
            </div>
          ))}
        </div>
      )}
    </WidgetShell>
  );
}
