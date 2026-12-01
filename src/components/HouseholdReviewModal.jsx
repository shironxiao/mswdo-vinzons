import { ArrowLeft, ClipboardCheck, Save, Users, X } from 'lucide-react';
import {
  formatHouseholdDetailValue,
  getHouseholdDetailRows,
  getHouseholdPersonDetails,
} from '../lib/householdDetails.js';
import './HouseholdReviewModal.css';

export function HouseholdReviewDetails({ details }) {
  return (
    <dl className="vin-household-review-details">
      {details.map(([label, value]) => (
        <div className="vin-household-review-detail" key={label}>
          <dt>{label}</dt>
          <dd>{formatHouseholdDetailValue(value)}</dd>
        </div>
      ))}
    </dl>
  );
}

export default function HouseholdReviewModal({
  form,
  mode,
  isSaving,
  onEdit,
  onConfirm,
}) {
  const members = Array.isArray(form.members) ? form.members : [];
  const headName = form.head || 'Unnamed household head';
  const householdDetails = getHouseholdDetailRows(form);

  return (
    <div className="vin-household-review-overlay" onClick={onEdit}>
      <section
        className="vin-household-review-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="vin-household-review-title"
        onClick={(event) => event.stopPropagation()}
      >
        <header className="vin-household-review-header">
          <span className="vin-household-review-icon"><ClipboardCheck size={21} /></span>
          <div className="vin-household-review-heading">
            <h2 id="vin-household-review-title">Review household information</h2>
            <p>Please double-check these details before saving.</p>
          </div>
          <button type="button" className="vin-household-review-close" onClick={onEdit} aria-label="Back to form">
            <X size={19} />
          </button>
        </header>

        <div className="vin-household-review-body">
          <section className="vin-household-review-section">
            <h3>{headName}</h3>
            <HouseholdReviewDetails details={householdDetails} />
          </section>

          <section className="vin-household-review-section">
            <h3 className="vin-household-review-members-title">
              <Users size={17} />
              Household members ({members.length})
            </h3>
            {members.length ? (
              <div className="vin-household-review-members">
                {members.map((member, index) => (
                  <article className="vin-household-review-member" key={member.id || index}>
                    <h4>{member.name || `Member ${index + 1}`}</h4>
                    <HouseholdReviewDetails
                      details={getHouseholdPersonDetails(member, {
                        includeVulnerabilities: true,
                        includeHouseholdCharacteristics: true,
                        household: form,
                      })}
                    />
                  </article>
                ))}
              </div>
            ) : (
              <p className="vin-household-review-empty">No additional household members.</p>
            )}
          </section>
        </div>

        <footer className="vin-household-review-actions">
          <button type="button" className="vin-household-review-back" onClick={onEdit} disabled={isSaving}>
            <ArrowLeft size={17} />
            Back to form
          </button>
          <button type="button" className="vin-household-review-confirm" onClick={onConfirm} disabled={isSaving}>
            <Save size={17} />
            {isSaving
              ? 'Saving household...'
              : mode === 'register' ? 'Confirm & Register' : 'Confirm & Save Changes'}
          </button>
        </footer>
      </section>
    </div>
  );
}
