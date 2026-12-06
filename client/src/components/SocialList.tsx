import React, { useState } from 'react';
import { addPayments, updateSocial } from '../api';
import { Payment, PricingMode, SocialSummary } from '../types';
import { formatCurrency } from '../utils/format';

interface SocialListProps {
  socials: SocialSummary[];
  onTogglePaid: (payment: Payment) => Promise<void>;
  onDeletePayment: (paymentId: string) => Promise<void>;
  onDeleteSocial: (socialId: string) => Promise<void>;
}

interface SocialDetailPanelProps {
  social: SocialSummary;
  onTogglePaid: (payment: Payment) => Promise<void>;
  onDeletePayment: (paymentId: string) => Promise<void>;
}

const SocialDetailPanel: React.FC<SocialDetailPanelProps> = ({
  social,
  onTogglePaid,
  onDeletePayment,
}) => {
  const [attendeeName, setAttendeeName] = useState('');
  const [modeDraft, setModeDraft] = useState<PricingMode>(social.pricingMode);
  const [fixedPriceDraft, setFixedPriceDraft] = useState<string>(
    String(social.fixedPrice ?? social.distributedCost)
  );
  const [syncUnpaid, setSyncUnpaid] = useState(true);
  const [editingNote, setEditingNote] = useState(false);
  const [noteDraft, setNoteDraft] = useState(social.note ?? '');
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const [panelError, setPanelError] = useState<string | null>(null);

  const signupUrl = social.signupUrl;

  const handleCopyLink = async () => {
    if (!signupUrl) return;
    try {
      await navigator.clipboard.writeText(signupUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setPanelError(`Copy failed — share this URL: ${signupUrl}`);
    }
  };

  const handleAddAttendee = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = attendeeName.trim();
    if (!trimmed) {
      setPanelError('Please enter an attendee name');
      return;
    }

    setBusy(true);
    setPanelError(null);
    try {
      await addPayments(social.id, { participantName: trimmed });
      setAttendeeName('');
    } catch (err) {
      setPanelError(err instanceof Error ? err.message : 'Failed to add attendee');
    } finally {
      setBusy(false);
    }
  };

  const handleSaveNote = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setPanelError(null);
    try {
      await updateSocial(social.id, { note: noteDraft });
      setEditingNote(false);
    } catch (err) {
      setPanelError(err instanceof Error ? err.message : 'Failed to save note');
    } finally {
      setBusy(false);
    }
  };

  const handleUpdatePricing = async () => {
    setBusy(true);
    setPanelError(null);
    try {
      const parsedFixed = Number(fixedPriceDraft);
      await updateSocial(social.id, {
        pricingMode: modeDraft,
        fixedPrice:
          modeDraft === 'fixed' && Number.isFinite(parsedFixed) && parsedFixed >= 0
            ? parsedFixed
            : undefined,
        syncUnpaidAmounts: syncUnpaid,
      });
    } catch (err) {
      setPanelError(err instanceof Error ? err.message : 'Failed to update pricing');
    } finally {
      setBusy(false);
    }
  };

  const pricingDirty =
    modeDraft !== social.pricingMode ||
    (modeDraft === 'fixed' && Number(fixedPriceDraft) !== (social.fixedPrice ?? 0));

  return (
    <div className="social-detail-panel">
      {panelError && <div className="error-banner">{panelError}</div>}

      <div className="social-meta" style={{ marginBottom: '0.75rem' }}>
        Breakdown: {social.durationHours}h @ {formatCurrency(social.courtCostPerHour)}/hr (
        {formatCurrency(social.totalCourtCost)}) + {social.tubesUsed} tubes @{' '}
        {formatCurrency(social.tubesCostPerSession)} ({formatCurrency(social.totalTubesCost)}) ={' '}
        <strong>{formatCurrency(social.totalCost)}</strong> total • Distributed:{' '}
        <strong>
          {social.participants > 0 ? formatCurrency(social.distributedCost) : '—'}
        </strong>
      </div>

      <div className="note-box">
        {editingNote ? (
          <form onSubmit={handleSaveNote} className="note-edit-form">
            <input
              type="text"
              placeholder="Optional note (e.g. Court 3 & 4, PayID...)"
              value={noteDraft}
              onChange={(e) => setNoteDraft(e.target.value)}
            />
            <button type="submit" className="primary" disabled={busy}>
              Save Note
            </button>
            <button
              type="button"
              onClick={() => {
                setNoteDraft(social.note ?? '');
                setEditingNote(false);
              }}
              disabled={busy}
            >
              Cancel
            </button>
          </form>
        ) : (
          <div className="note-display">
            <span>
              <strong>Note:</strong>{' '}
              {social.note ? social.note : <em className="social-meta">None</em>}
            </span>
            <button
              type="button"
              onClick={() => {
                setNoteDraft(social.note ?? '');
                setEditingNote(true);
              }}
            >
              {social.note ? 'Edit Note' : 'Add Note'}
            </button>
          </div>
        )}
      </div>

      {signupUrl ? (
        <div className="share-link-bar">
          <strong>Sign-up link:</strong>
          <span className="share-link-url" title={signupUrl}>
            {signupUrl}
          </span>
          <button type="button" onClick={handleCopyLink}>
            {copied ? 'Copied!' : 'Copy Link'}
          </button>
          <a href={signupUrl} target="_blank" rel="noreferrer">
            Open
          </a>
        </div>
      ) : null}

      <div className="pricing-bar">
        <strong>Pricing:</strong>
        <label style={{ display: 'inline-flex', alignItems: 'center', gap: '0.25rem' }}>
          <input
            type="radio"
            checked={modeDraft === 'distributed'}
            onChange={() => setModeDraft('distributed')}
            style={{ width: 'auto' }}
          />
          Distributed ({social.participants > 0 ? formatCurrency(social.distributedCost) : '—'})
        </label>
        <label style={{ display: 'inline-flex', alignItems: 'center', gap: '0.25rem' }}>
          <input
            type="radio"
            checked={modeDraft === 'fixed'}
            onChange={() => setModeDraft('fixed')}
            style={{ width: 'auto' }}
          />
          Fixed ($)
        </label>
        {modeDraft === 'fixed' && (
          <input
            type="number"
            min={0}
            step="0.01"
            value={fixedPriceDraft}
            onChange={(e) => setFixedPriceDraft(e.target.value)}
            aria-label="Fixed price per person"
          />
        )}
        <label style={{ display: 'inline-flex', alignItems: 'center', gap: '0.25rem' }}>
          <input
            type="checkbox"
            checked={syncUnpaid}
            onChange={(e) => setSyncUnpaid(e.target.checked)}
            style={{ width: 'auto' }}
          />
          Sync unpaid
        </label>
        <button
          type="button"
          className="primary"
          disabled={busy || !pricingDirty}
          onClick={handleUpdatePricing}
        >
          Apply
        </button>
      </div>

      <div className="payments-section">
        <form className="add-payment-form" onSubmit={handleAddAttendee}>
          <input
            type="text"
            placeholder="Enter attendee name"
            value={attendeeName}
            onChange={(e) => setAttendeeName(e.target.value)}
            required
          />
          <button type="submit" className="primary" disabled={busy || !attendeeName.trim()}>
            Add Attendee
          </button>
        </form>

        {social.payments.length === 0 ? (
          <p className="social-meta" style={{ margin: 0 }}>
            No attendees added yet. Enter a name above or share the sign-up link.
          </p>
        ) : (
          <ul className="payment-list">
            {social.payments.map((payment) => (
              <li className="payment-row" key={payment.id}>
                <div>
                  <strong>{payment.participantName}</strong> — {formatCurrency(payment.amount)}{' '}
                  <span className={`badge ${payment.paid ? 'badge-green' : 'badge-red'}`}>
                    {payment.paid ? 'Paid' : 'Owes'}
                  </span>
                </div>
                <div className="payment-actions">
                  <button
                    type="button"
                    className="icon-btn"
                    title={payment.paid ? 'Mark unpaid' : 'Mark paid'}
                    onClick={() => onTogglePaid(payment)}
                    disabled={busy}
                  >
                    <span className="material-symbols-outlined">
                      {payment.paid ? 'check_circle' : 'radio_button_unchecked'}
                    </span>
                  </button>
                  <button
                    type="button"
                    className="icon-btn icon-btn-danger"
                    title="Remove attendee"
                    onClick={() => onDeletePayment(payment.id)}
                    disabled={busy}
                  >
                    <span className="material-symbols-outlined">close</span>
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
};

const SocialList: React.FC<SocialListProps> = ({ socials, onTogglePaid, onDeletePayment, onDeleteSocial }) => {
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [tableError, setTableError] = useState<string | null>(null);

  if (socials.length === 0) {
    return (
      <div className="card">
        <h3>Social Sessions</h3>
        <p className="social-meta" style={{ margin: 0 }}>
          No badminton socials recorded yet. Create one on the left to calculate costs and track who
          owes you.
        </p>
      </div>
    );
  }

  const toggleExpand = (id: string) => {
    setExpandedId((prev) => (prev === id ? null : id));
  };

  const handleDeleteSocial = async (id: string) => {
    setDeletingId(id);
    setTableError(null);
    try {
      await onDeleteSocial(id);
      if (expandedId === id) setExpandedId(null);
    } catch (err) {
      setTableError(err instanceof Error ? err.message : 'Failed to delete social');
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <div className="card">
      <div className="social-header" style={{ marginBottom: '0.5rem' }}>
        <div>
          <h3 style={{ marginBottom: '0.15rem' }}>Social Sessions</h3>
          <div className="social-meta">Click a row to drill into attendees and mark payments.</div>
        </div>
      </div>

      {tableError && <div className="error-banner">{tableError}</div>}

      <div className="table-wrapper">
        <table className="socials-table">
          <thead>
            <tr>
              <th>Session</th>
              <th>Attendees</th>
              <th>Cost</th>
              <th>Pricing</th>
              <th>Profit</th>
              <th>Collected / Owed</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody>
            {socials.map((social) => {
              const isExpanded = expandedId === social.id;
              const unpaidCount = social.payments.filter((p) => !p.paid).length;
              return (
                <React.Fragment key={social.id}>
                  <tr
                    className={`social-summary-row ${isExpanded ? 'expanded' : ''}`}
                    onClick={() => toggleExpand(social.id)}
                  >
                    <td>
                      <strong>{social.name}</strong>
                      <div className="social-meta">
                        {social.date}
                        {social.note ? ` • ${social.note}` : ''}
                      </div>
                    </td>
                    <td>
                      <strong>{social.participants}</strong>
                      {unpaidCount > 0 && (
                        <div className="social-meta text-danger">{unpaidCount} unpaid</div>
                      )}
                    </td>
                    <td>
                      <div>{formatCurrency(social.totalCost)}</div>
                      <div className="social-meta">
                        {social.participants > 0
                          ? `${formatCurrency(social.distributedCost)}/ea`
                          : '—'}
                      </div>
                    </td>
                    <td>
                      <span
                        className={`badge ${
                          social.pricingMode === 'fixed' ? 'badge-purple' : 'badge-blue'
                        }`}
                      >
                        {social.pricingMode === 'fixed'
                          ? `Fixed ${formatCurrency(social.chargePerPerson)}`
                          : 'Distributed'}
                      </span>
                    </td>
                    <td>
                      <strong
                        className={
                          social.potentialProfit > 0
                            ? 'text-success'
                            : social.potentialProfit < 0
                              ? 'text-danger'
                              : ''
                        }
                      >
                        {social.potentialProfit > 0 ? '+' : ''}
                        {formatCurrency(social.potentialProfit)}
                      </strong>
                    </td>
                    <td>
                      <span className="text-success">{formatCurrency(social.collectedAmount)}</span>{' '}
                      /{' '}
                      <span className={social.outstandingAmount > 0 ? 'text-danger' : ''}>
                        {formatCurrency(social.outstandingAmount)}
                      </span>
                    </td>
                    <td onClick={(e) => e.stopPropagation()}>
                      <div className="row-actions">
                        <button
                          type="button"
                          className="icon-btn"
                          title={isExpanded ? 'Hide details' : 'Manage details'}
                          onClick={() => toggleExpand(social.id)}
                        >
                          <span className="material-symbols-outlined">
                            {isExpanded ? 'expand_less' : 'expand_more'}
                          </span>
                        </button>
                        <button
                          type="button"
                          className="icon-btn icon-btn-danger"
                          title="Delete session"
                          onClick={() => handleDeleteSocial(social.id)}
                          disabled={deletingId === social.id}
                        >
                          <span className="material-symbols-outlined">delete</span>
                        </button>
                      </div>
                    </td>
                  </tr>
                  {isExpanded && (
                    <tr className="social-detail-row">
                      <td colSpan={7}>
                        <SocialDetailPanel
                          social={social}
                          onTogglePaid={onTogglePaid}
                          onDeletePayment={onDeletePayment}
                        />
                      </td>
                    </tr>
                  )}
                </React.Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
};

export default SocialList;
