import AdminAccountInformationPanel from './AdminAccountInformationPanel.jsx';
import './Settings.css';

export default function Settings() {
  return (
    <div className="vin-settings-page">
      {/* Header */}
      <header className="vin-settings-header">
        <div className="vin-settings-header-text">
          <span className="vin-settings-eyebrow">WORKSPACE CONFIGURATION</span>
          <h1 className="vin-settings-title">Settings</h1>
          <p className="vin-settings-desc">
            Manage administrator credentials.
          </p>
        </div>
      </header>

      <main className="vin-settings-card">
        <AdminAccountInformationPanel />
      </main>
    </div>
  );
}
