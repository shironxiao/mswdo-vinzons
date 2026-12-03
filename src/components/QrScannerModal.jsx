import { useState, useEffect, useRef } from 'react';
import { X, QrCode, AlertCircle } from 'lucide-react';

export default function QrScannerModal({
  onScan,
  onClose,
  title = 'Scan Stub QR Code',
  hint = 'Point camera at printed stub or household QR code'
}) {
  const instanceRef = useRef(null);
  const isStoppingRef = useRef(false);
  const onScanRef = useRef(onScan);
  const disposePromiseRef = useRef(null);
  const disposeScannerRef = useRef(null);
  const startPromiseRef = useRef(null);

  const [manualCode, setManualCode] = useState('');
  const [cameraError, setCameraError] = useState(null);

  useEffect(() => {
    onScanRef.current = onScan;
  }, [onScan]);

  useEffect(() => {
    let isMounted = true;
    const previousDispose = disposePromiseRef.current;
    disposePromiseRef.current = null;
    isStoppingRef.current = false;

    const disposeScanner = async (inst) => {
      if (!inst) return;
      if (disposePromiseRef.current) return disposePromiseRef.current;

      disposePromiseRef.current = (async () => {
        try {
          await startPromiseRef.current;
        } catch {
          // A failed camera start still needs its scanner view cleared.
        }

        try {
          if (typeof inst.getState === 'function' && inst.getState() === 2) {
            await inst.stop();
          }
        } catch (err) {
          console.warn('Could not stop the QR scanner cleanly:', err);
        }

        try {
          inst.clear();
        } catch (err) {
          console.warn('Could not clear the QR scanner view:', err);
        }
      })();
      return disposePromiseRef.current;
    };
    disposeScannerRef.current = disposeScanner;

    const startScanner = async () => {
      try {
        await previousDispose;
        if (!isMounted) return;
        const { Html5Qrcode } = await import('html5-qrcode');
        if (!isMounted) return;
        const container = document.getElementById('qr-reader-el');
        if (!container) return;

        const scanner = new Html5Qrcode('qr-reader-el');
        instanceRef.current = scanner;

        const startPromise = scanner.start(
          { facingMode: 'environment' },
          { fps: 10, qrbox: { width: 220, height: 220 } },
          async (text) => {
            if (isStoppingRef.current) return;
            isStoppingRef.current = true;
            await disposeScanner(scanner);

            if (isMounted && onScanRef.current) {
              onScanRef.current(text);
            }
          },
          () => {}
        );
        startPromiseRef.current = startPromise;
        try {
          await startPromise;
        } finally {
          if (startPromiseRef.current === startPromise) {
            startPromiseRef.current = null;
          }
        }
      } catch (err) {
        console.warn('QR camera error:', err);
        if (isMounted) {
          setCameraError(err.message || 'Unable to access camera. Please allow camera permissions or enter code manually.');
        }
        await disposeScanner(instanceRef.current);
      }
    };

    startScanner();

    return () => {
      isMounted = false;
      isStoppingRef.current = true;
      disposeScannerRef.current = null;
      if (instanceRef.current) {
        disposeScanner(instanceRef.current);
        instanceRef.current = null;
      }
    };
  }, []); // Run ONCE on mount so stream is never recreated repeatedly

  const handleManualSubmit = async (e) => {
    e.preventDefault();
    if (manualCode.trim()) {
      isStoppingRef.current = true;
      await disposeScannerRef.current?.(instanceRef.current);
      onScanRef.current?.(manualCode.trim());
    }
  };

  return (
    <div className="vin-hh-qr-overlay" onClick={onClose} style={{
      position: 'fixed',
      top: 0,
      left: 0,
      right: 0,
      bottom: 0,
      backgroundColor: 'rgba(15, 23, 42, 0.75)',
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      zIndex: 9999,
      padding: '16px'
    }}>
      <div className="vin-hh-qr-box" onClick={(e) => e.stopPropagation()} style={{
        background: '#ffffff',
        borderRadius: '16px',
        width: '100%',
        maxWidth: '420px',
        padding: '20px',
        boxShadow: '0 20px 25px -5px rgba(0, 0, 0, 0.2)'
      }}>
        <div className="vin-hh-qr-header" style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          marginBottom: '12px'
        }}>
          <span className="vin-hh-qr-title" style={{
            fontSize: '1rem',
            fontWeight: 700,
            display: 'flex',
            alignItems: 'center',
            gap: '8px',
            color: '#1e293b'
          }}>
            <QrCode size={18} color="#7c3aed" /> {title}
          </span>
          <button type="button" className="vin-mob-sheet-close" onClick={onClose} style={{
            background: 'none',
            border: 'none',
            cursor: 'pointer',
            padding: '4px'
          }}>
            <X size={18} />
          </button>
        </div>

        {cameraError ? (
          <div style={{
            padding: '16px',
            background: '#fef2f2',
            border: '1px solid #fecaca',
            borderRadius: '12px',
            color: '#991b1b',
            fontSize: '0.84rem',
            display: 'flex',
            alignItems: 'flex-start',
            gap: '10px'
          }}>
            <AlertCircle size={20} color="#dc2626" style={{ flexShrink: 0, marginTop: 2 }} />
            <div>
              <strong>Camera Unavailable:</strong>
              <div style={{ marginTop: 4 }}>{cameraError}</div>
              <div style={{ marginTop: 6, fontSize: '0.78rem', color: '#b91c1c' }}>
                You can still verify by typing or pasting the code below.
              </div>
            </div>
          </div>
        ) : (
          <div id="qr-reader-el" style={{ width: '100%', minHeight: 220, borderRadius: '12px', overflow: 'hidden', background: '#0f172a' }} />
        )}

        <p className="vin-hh-qr-hint" style={{
          fontSize: '0.8rem',
          color: '#64748b',
          textAlign: 'center',
          marginTop: '10px'
        }}>{hint}</p>
        
        {/* Manual code input alternative */}
        <form onSubmit={handleManualSubmit} style={{ marginTop: 12, borderTop: '1px solid #e2e8f0', paddingTop: 12, display: 'flex', gap: 6 }}>
          <input
            type="text"
            placeholder="Or enter code (e.g. HH-CLN-0001, STB-001001)..."
            value={manualCode}
            onChange={(e) => setManualCode(e.target.value)}
            style={{
              flex: 1,
              border: '1.5px solid #cbd5e1',
              borderRadius: 8,
              padding: '8px 10px',
              fontSize: '0.84rem',
              color: '#0f172a',
              outline: 'none',
            }}
          />
          <button
            type="submit"
            className="vin-mob-row-btn assign"
            style={{ padding: '0 12px', whiteSpace: 'nowrap' }}
          >
            Submit
          </button>
        </form>
      </div>
    </div>
  );
}
