import { useEffect, useRef } from 'react';
import { AlertTriangle, CheckCircle2, Info, LogOut, Trash2, X, XCircle } from 'lucide-react';

export function ConfirmModal({
  isOpen,
  title = 'Confirm Action',
  message = 'Are you sure you want to proceed?',
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  variant = 'danger',
  showCancelButton = true,
  onConfirm,
  onCancel,
}) {
  const dialogRef = useRef(null);
  const cancelButtonRef = useRef(null);
  const confirmButtonRef = useRef(null);
  const onCancelRef = useRef(onCancel);
  const previouslyFocusedRef = useRef(null);

  useEffect(() => {
    onCancelRef.current = onCancel;
  }, [onCancel]);

  useEffect(() => {
    if (!isOpen) return undefined;

    previouslyFocusedRef.current = document.activeElement;
    (showCancelButton ? cancelButtonRef.current : confirmButtonRef.current)?.focus();

    const handleKeyDown = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onCancelRef.current?.();
        return;
      }

      if (event.key !== 'Tab') return;
      if (!dialogRef.current) return;
      const focusableElements = Array.from(
        dialogRef.current?.querySelectorAll('button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])') || []
      );
      const firstElement = focusableElements[0];
      const lastElement = focusableElements[focusableElements.length - 1];

      if (!firstElement) return;
      if (!dialogRef.current.contains(document.activeElement)) {
        event.preventDefault();
        (event.shiftKey ? lastElement : firstElement).focus();
      } else if (event.shiftKey && document.activeElement === firstElement) {
        event.preventDefault();
        lastElement.focus();
      } else if (!event.shiftKey && document.activeElement === lastElement) {
        event.preventDefault();
        firstElement.focus();
      }
    };

    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      if (previouslyFocusedRef.current?.isConnected) previouslyFocusedRef.current.focus();
    };
  }, [isOpen, showCancelButton]);

  if (!isOpen) return null;

  const getIcon = () => {
    switch (variant) {
      case 'success':
        return <CheckCircle2 size={24} color="#15803d" />;
      case 'error':
        return <XCircle size={24} color="#dc2626" />;
      case 'danger':
        return <Trash2 size={24} color="#dc2626" />;
      case 'warning':
        return <LogOut size={24} color="#d97706" />;
      case 'info':
        return <Info size={24} color="#2563eb" />;
      case 'primary':
      default:
        return <AlertTriangle size={24} color="#7c3aed" />;
    }
  };

  const getBadgeBg = () => {
    switch (variant) {
      case 'success':
        return '#dcfce7';
      case 'error':
        return '#fee2e2';
      case 'danger':
        return '#fee2e2';
      case 'warning':
        return '#fef3c7';
      case 'info':
        return '#dbeafe';
      case 'primary':
      default:
        return '#f3e8ff';
    }
  };

  const getConfirmBtnStyle = () => {
    switch (variant) {
      case 'success':
        return {
          background: '#15803d',
          color: '#ffffff',
          border: 'none',
        };
      case 'error':
        return {
          background: '#dc2626',
          color: '#ffffff',
          border: 'none',
        };
      case 'danger':
        return {
          background: '#dc2626',
          color: '#ffffff',
          border: 'none',
        };
      case 'warning':
        return {
          background: '#7c3aed',
          color: '#ffffff',
          border: 'none',
        };
      case 'info':
        return {
          background: '#2563eb',
          color: '#ffffff',
          border: 'none',
        };
      case 'primary':
      default:
        return {
          background: '#7c3aed',
          color: '#ffffff',
          border: 'none',
        };
    }
  };

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        backgroundColor: 'rgba(15, 23, 42, 0.55)',
        backdropFilter: 'blur(4px)',
        WebkitBackdropFilter: 'blur(4px)',
        zIndex: 9999,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '16px',
        animation: 'fadeIn 0.15s ease',
      }}
      onClick={() => onCancel?.()}
    >
      <div
        ref={dialogRef}
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="confirm-modal-title"
        aria-describedby="confirm-modal-message"
        style={{
          background: '#ffffff',
          borderRadius: '18px',
          width: '100%',
          maxWidth: '400px',
          padding: '24px',
          boxShadow: '0 20px 50px rgba(0, 0, 0, 0.2)',
          boxSizing: 'border-box',
          position: 'relative',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div style={{ display: 'flex', alignItems: 'flex-start', gap: '14px', marginBottom: '16px' }}>
          <div
            style={{
              width: '44px',
              height: '44px',
              borderRadius: '12px',
              backgroundColor: getBadgeBg(),
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              flexShrink: 0,
            }}
          >
            {getIcon()}
          </div>
          <div style={{ flex: 1, minWidth: 0 }}>
            <h3
              id="confirm-modal-title"
              style={{
                fontSize: '1.15rem',
                fontWeight: 800,
                color: '#0f172a',
                margin: '0 0 6px 0',
                lineHeight: 1.25,
              }}
            >
              {title}
            </h3>
            <p
              id="confirm-modal-message"
              style={{
                fontSize: '0.88rem',
                color: '#475569',
                margin: 0,
                lineHeight: 1.45,
              }}
            >
              {message}
            </p>
          </div>
          <button
            type="button"
            aria-label="Close dialog"
            onClick={() => onCancel?.()}
            style={{
              background: 'none',
              border: 'none',
              color: '#94a3b8',
              cursor: 'pointer',
              width: '44px',
              height: '44px',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              borderRadius: '6px',
            }}
          >
            <X size={18} />
          </button>
        </div>

        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px', marginTop: '20px' }}>
          {showCancelButton && (
            <button
              type="button"
              ref={cancelButtonRef}
              onClick={() => onCancel?.()}
              style={{
                padding: '11px 18px',
                minHeight: '44px',
                borderRadius: '10px',
                border: '1.5px solid #cbd5e1',
                background: '#ffffff',
                color: '#334155',
                fontSize: '0.88rem',
                fontWeight: 700,
                cursor: 'pointer',
                transition: 'background-color 0.15s ease',
              }}
            >
              {cancelLabel}
            </button>
          )}
          <button
            type="button"
            ref={confirmButtonRef}
            onClick={onConfirm}
            style={{
              padding: '9px 20px',
              minHeight: '44px',
              borderRadius: '10px',
              fontSize: '0.88rem',
              fontWeight: 700,
              cursor: 'pointer',
              boxShadow: '0 2px 8px rgba(0,0,0,0.12)',
              ...getConfirmBtnStyle(),
            }}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
