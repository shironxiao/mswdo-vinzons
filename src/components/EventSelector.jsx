// EventSelector.jsx
// Dropdown to display current active event, switch to past events (read‑only), and start/conclude events.

import { useContext, useEffect, useRef, useState } from 'react';
import { EventContext } from '../context/eventContext.js';
import { ConfirmModal } from './ConfirmModal.jsx';
import { Check, AlertCircle, X, CalendarDays, History, ChevronDown, Search, LoaderCircle } from 'lucide-react';

const DISASTER_TYPES = [
  'Typhoon',
  'Flood',
  'Earthquake',
  'Fire',
  'Landslide',
  'Tsunami',
  'Storm Surge',
  'Other',
];

export default function EventSelector() {
  const {
    selectedEvent,
    setSelectedEvent,
    allEvents,
    startNewEvent,
    concludeCurrentEvent,
    refreshEvents,
  } = useContext(EventContext);

  const [showMenu, setShowMenu] = useState(false);
  const [newEventName, setNewEventName] = useState('');
  const [newEventType, setNewEventType] = useState('Typhoon');
  const [customEventType, setCustomEventType] = useState('');
  const [showHistory, setShowHistory] = useState(false);
  const [historySearch, setHistorySearch] = useState('');
  const [actionError, setActionError] = useState('');
  const [pendingAction, setPendingAction] = useState(null);
  const [showConcludeConfirm, setShowConcludeConfirm] = useState(false);
  const triggerRef = useRef(null);
  const menuDialogRef = useRef(null);
  const historyDialogRef = useRef(null);
  const wasOpenRef = useRef(false);
  const isSubmitting = pendingAction !== null;

  useEffect(() => {
    if (!showMenu) return undefined;
    const handleKeyDown = (event) => {
      if (event.key === 'Escape' && showConcludeConfirm) return;
      if (event.key === 'Escape' && !isSubmitting && showHistory) setShowHistory(false);
      else if (event.key === 'Escape' && !isSubmitting) setShowMenu(false);
      else if (event.key === 'Tab') {
        const activeDialog = showHistory ? historyDialogRef.current : menuDialogRef.current;
        const focusableElements = Array.from(
          activeDialog?.querySelectorAll(
            'button:not([disabled]), input:not([disabled]), select:not([disabled]), [href], [tabindex]:not([tabindex="-1"])'
          ) || []
        ).filter((element) => element.getClientRects().length > 0);
        const firstElement = focusableElements[0];
        const lastElement = focusableElements[focusableElements.length - 1];

        if (!firstElement) return;
        if (!activeDialog.contains(document.activeElement)) {
          event.preventDefault();
          (event.shiftKey ? lastElement : firstElement).focus();
        } else if (event.shiftKey && document.activeElement === firstElement) {
          event.preventDefault();
          lastElement.focus();
        } else if (!event.shiftKey && document.activeElement === lastElement) {
          event.preventDefault();
          firstElement.focus();
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [showMenu, showHistory, isSubmitting, showConcludeConfirm]);

  useEffect(() => {
    if (showMenu) {
      const dialogCloseButton = showHistory
        ? historyDialogRef.current?.querySelector('.event-modal-close')
        : menuDialogRef.current?.querySelector('.event-modal-close');
      dialogCloseButton?.focus();
    } else if (wasOpenRef.current) {
      triggerRef.current?.focus();
    }

    wasOpenRef.current = showMenu;
  }, [showMenu, showHistory]);

  const hasActiveEvent = allEvents.some(
    (event) => event.status === 'Active' && event.id !== 'default-active-event'
  );
  const activeEvents = allEvents.filter((event) => event.status === 'Active');
  const historicalEvents = allEvents.filter((event) => event.status !== 'Active');
  const filteredHistoricalEvents = historicalEvents.filter((event) => {
    const query = historySearch.trim().toLowerCase();
    return !query || [
      event.event_name,
      event.event_type,
      event.status,
      event.declared_at && new Date(event.declared_at).toLocaleDateString(),
      event.concluded_at && new Date(event.concluded_at).toLocaleDateString(),
    ].some((value) => String(value || '').toLowerCase().includes(query));
  });

  const handleSelect = (event) => {
    setSelectedEvent(event);
    setShowHistory(false);
    setShowMenu(false);
  };

  const handleStartNew = async () => {
    if (!newEventName.trim()) return;
    setActionError('');
    setPendingAction('start');
    try {
      const eventType = newEventType === 'Other' ? customEventType.trim() : newEventType;
      await startNewEvent(newEventName.trim(), eventType);
      setNewEventName('');
      setNewEventType('Typhoon');
      setCustomEventType('');
      setShowMenu(false);
    } catch (error) {
      setActionError(error.message || 'Could not start the evacuation operation.');
    } finally {
      setPendingAction(null);
    }
  };

  const handleConclude = () => {
    setShowConcludeConfirm(true);
  };

  const confirmConclude = async () => {
    if (!selectedEvent) return;
    setShowConcludeConfirm(false);
    setActionError('');
    setPendingAction('conclude');
    try {
      await concludeCurrentEvent();
      await refreshEvents();
      setShowMenu(false);
    } catch (error) {
      setActionError(error.message || 'Could not conclude the evacuation operation.');
    } finally {
      setPendingAction(null);
    }
  };

  return (
    <div className="event-selector">
      <button
        type="button"
        className="event-btn"
        ref={triggerRef}
        onClick={() => setShowMenu(!showMenu)}
        aria-label={selectedEvent ? `Selected operation: ${selectedEvent.event_name}` : 'Select operation'}
        aria-haspopup="dialog"
        aria-expanded={showMenu}
      >
        {selectedEvent ? (
          <>
            <span className={`event-btn-status-dot ${selectedEvent.status === 'Active' ? 'active' : 'historical'}`} />
            <span className="event-btn-status">
              {selectedEvent.status === 'Active' ? 'Active' : 'Past operation'}
            </span>
            <span className="event-btn-divider" aria-hidden="true" />
            <span className="event-btn-name">{selectedEvent.event_name}</span>
          </>
        ) : (
          <span className="event-btn-name">Select operation</span>
        )}
        <ChevronDown size={16} className="event-btn-chevron" aria-hidden="true" />
      </button>
      {showMenu && (
        <div className="event-modal-backdrop" onClick={() => !isSubmitting && setShowMenu(false)}>
          <section
            className="event-menu"
            id="event-operation-dialog"
            ref={menuDialogRef}
            role="dialog"
            aria-modal={!showHistory}
            aria-hidden={showHistory}
            aria-labelledby="event-modal-title"
            onClick={(event) => event.stopPropagation()}
          >
            <header className="event-modal-header">
              <div className="event-modal-title-wrap">
                <span className="event-modal-icon"><CalendarDays size={20} /></span>
                <div>
                  <h2 id="event-modal-title">Evacuation Operations</h2>
                  <p>Select an operation to view its records.</p>
                </div>
              </div>
              <button
                type="button"
                className="event-modal-close"
                onClick={() => setShowMenu(false)}
                disabled={isSubmitting}
                aria-label="Close event selector"
              >
                <X size={20} />
              </button>
            </header>

            <div className="event-modal-body">
              <div className="event-modal-section-heading">
                <span>Current operation</span>
                <span className="event-count">{activeEvents.length}</span>
              </div>
              <div className="event-list">
                {activeEvents.length > 0 ? activeEvents.map((ev) => {
                  const isSelected = selectedEvent?.id === ev.id;
                  return (
                    <button
                      key={ev.id}
                      type="button"
                      onClick={() => handleSelect(ev)}
                      disabled={isSubmitting}
                      className={`event-option ${isSelected ? 'selected' : ''}`}
                    >
                      <span className={`event-status-indicator ${ev.status === 'Active' ? 'active' : 'historical'}`} />
                      <span className="event-option-details">
                        <span className="event-option-name">{ev.event_name}</span>
                        <span className="event-option-meta">
                          {ev.event_type || 'Disaster'} · Active operation
                          {ev.declared_at && ` · ${new Date(ev.declared_at).toLocaleDateString()}`}
                        </span>
                      </span>
                      {isSelected && <Check size={18} className="event-option-check" />}
                    </button>
                  );
                }) : (
                  <p className="event-empty-state">No active operation. Start a new operation below.</p>
                )}
              </div>

              <button
                type="button"
                className="event-history-toggle"
                disabled={isSubmitting}
                onClick={() => {
                  setHistorySearch('');
                  setShowHistory(true);
                }}
                aria-haspopup="dialog"
              >
                <span><History size={16} /> View event history <span className="event-count">{historicalEvents.length}</span></span>
              </button>

              {selectedEvent?.status !== 'Active' && (
                <div className="event-readonly-notice">
                  <AlertCircle size={17} />
                  <span>Historical event selected — event operations are read-only.</span>
                </div>
              )}

              <div className="event-create-section">
                <div className="event-create-heading">
                  <div>
                    <h3>Start a new operation</h3>
                    <p>Create an operation to begin recording evacuation activity.</p>
                  </div>
                </div>
                <label className="event-field-label" htmlFor="new-event-name">Operation name</label>
                <input
                  id="new-event-name"
                  type="text"
                  placeholder="e.g. Typhoon Uwan"
                  value={newEventName}
                  onChange={(e) => setNewEventName(e.target.value)}
                  maxLength={150}
                  disabled={isSubmitting}
                />
                <label className="event-field-label" htmlFor="new-event-type">Disaster type</label>
                <div className="event-type-select-wrap">
                  <select
                    id="new-event-type"
                    className="event-type-select"
                    value={newEventType}
                    onChange={(event) => setNewEventType(event.target.value)}
                    disabled={isSubmitting}
                  >
                    {DISASTER_TYPES.map((type) => (
                      <option key={type} value={type}>{type}</option>
                    ))}
                  </select>
                  <ChevronDown size={18} aria-hidden="true" />
                </div>
                {newEventType === 'Other' && (
                  <>
                    <label className="event-field-label" htmlFor="custom-event-type">
                      Specify disaster type
                    </label>
                    <input
                      id="custom-event-type"
                      type="text"
                      placeholder="Enter disaster type"
                      value={customEventType}
                      onChange={(e) => setCustomEventType(e.target.value)}
                      maxLength={50}
                      required
                      disabled={isSubmitting}
                    />
                  </>
                )}
                <button
                  type="button"
                  className="event-primary-action"
                  aria-describedby={hasActiveEvent ? 'event-action-hint' : undefined}
                  onClick={handleStartNew}
                  disabled={
                    isSubmitting ||
                    !newEventName.trim() ||
                    hasActiveEvent ||
                    (newEventType === 'Other' && !customEventType.trim())
                  }
                >
                  {pendingAction === 'start' && <LoaderCircle className="event-action-spinner" size={17} aria-hidden="true" />}
                  {pendingAction === 'start' ? 'Starting operation…' : 'Start New Evacuation Operation'}
                </button>
                {hasActiveEvent && (
                  <small className="event-action-hint" id="event-action-hint">
                    Conclude the active operation before starting another.
                  </small>
                )}
              </div>

              {selectedEvent && selectedEvent.status === 'Active' && selectedEvent.id !== 'default-active-event' && (
                <button
                  type="button"
                  className="event-conclude-action"
                  onClick={handleConclude}
                  disabled={isSubmitting}
                >
                  {pendingAction === 'conclude' && <LoaderCircle className="event-action-spinner" size={17} aria-hidden="true" />}
                  {pendingAction === 'conclude' ? 'Concluding operation…' : 'Conclude Active Operation'}
                </button>
              )}

              {pendingAction && (
                <p className="event-operation-progress" role="status">
                  {pendingAction === 'start'
                    ? 'Starting the evacuation operation…'
                    : 'Concluding the active evacuation operation…'}
                </p>
              )}

              {actionError && (
                <div className="event-action-error" role="alert">
                  <AlertCircle size={16} /> {actionError}
                </div>
              )}
            </div>
          </section>
        </div>
      )}
      {showHistory && showMenu && (
        <div className="event-modal-backdrop event-history-backdrop" onClick={() => setShowHistory(false)}>
          <section
            className="event-menu event-history-panel"
            ref={historyDialogRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby="event-history-title"
            onClick={(event) => event.stopPropagation()}
          >
            <header className="event-modal-header">
              <div className="event-modal-title-wrap">
                <span className="event-modal-icon"><History size={20} /></span>
                <div>
                  <h2 id="event-history-title">Event History</h2>
                  <p>Browse past evacuation operations.</p>
                </div>
              </div>
              <button
                type="button"
                className="event-modal-close"
                onClick={() => setShowHistory(false)}
                aria-label="Close event history"
              >
                <X size={20} />
              </button>
            </header>
            <div className="event-modal-body">
              <div className="event-modal-section-heading">
                <span>Past operations</span>
                <span className="event-count">{filteredHistoricalEvents.length}</span>
              </div>
              <label className="event-history-search">
                <Search size={18} aria-hidden="true" />
                <input
                  type="search"
                  value={historySearch}
                  onChange={(event) => setHistorySearch(event.target.value)}
                  placeholder="Search by operation, disaster type, or date..."
                  aria-label="Search past operations"
                />
                {historySearch && (
                  <button
                    type="button"
                    onClick={() => setHistorySearch('')}
                    aria-label="Clear event history search"
                  >
                    <X size={17} />
                  </button>
                )}
              </label>
              {historicalEvents.length > 0 ? (
                filteredHistoricalEvents.length > 0 ? (
                  <div className="event-list event-history-list" id="event-history-list">
                    {filteredHistoricalEvents.map((ev) => {
                      const isSelected = selectedEvent?.id === ev.id;
                      const eventStatus = ev.status === 'Archived'
                        ? 'Archived'
                        : ev.status === 'Concluded' ? 'Concluded' : 'Historical';
                      return (
                        <button
                          key={ev.id}
                          type="button"
                          onClick={() => handleSelect(ev)}
                          className={`event-option ${isSelected ? 'selected' : ''}`}
                        >
                          <span className="event-status-indicator historical" />
                          <span className="event-option-details">
                            <span className="event-option-name">{ev.event_name}</span>
                            <span className="event-option-meta">
                              {ev.event_type || 'Disaster'} · {eventStatus}
                              {ev.declared_at && ` · Started ${new Date(ev.declared_at).toLocaleDateString()}`}
                              {ev.concluded_at && ` · Ended ${new Date(ev.concluded_at).toLocaleDateString()}`}
                            </span>
                          </span>
                          {isSelected && <Check size={18} className="event-option-check" />}
                        </button>
                      );
                    })}
                  </div>
                ) : (
                  <p className="event-empty-state">No past operations match your search.</p>
                )
              ) : (
                <p className="event-empty-state">No past operations in the event history.</p>
              )}
            </div>
          </section>
        </div>
      )}
      <ConfirmModal
        isOpen={showConcludeConfirm}
        title="Conclude this operation?"
        message={`Concluding ${selectedEvent?.event_name || 'this operation'} will mark it as historical and prevent further changes.`}
        confirmLabel="Conclude Operation"
        variant="warning"
        onConfirm={confirmConclude}
        onCancel={() => setShowConcludeConfirm(false)}
      />
    </div>
  );
}
