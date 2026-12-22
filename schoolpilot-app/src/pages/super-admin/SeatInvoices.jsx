import { useNavigate } from 'react-router-dom';
import { ThemeToggle } from '../../components/ThemeToggle';
import SeatInvoiceList from './SeatInvoiceList';

export default function SeatInvoices() {
  const navigate = useNavigate();
  return (
    <div className="p-6 max-w-5xl mx-auto">
      <div className="flex items-center justify-between mb-6">
        <div className="flex items-center gap-4">
          <button type="button" aria-label="Back to schools" onClick={() => navigate('/super-admin/schools')}
            className="p-2 hover:bg-slate-100 rounded-lg">
            <svg className="w-4 h-4 text-slate-500" fill="none" viewBox="0 0 24 24" stroke="currentColor" aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 19l-7-7 7-7" /></svg>
          </button>
          <div>
            <h1 className="text-2xl font-bold text-slate-900">Extra Student Invoices</h1>
            <p className="text-sm text-slate-500">Prepared at the end of each month. Nothing goes to a school until you press Send.</p>
          </div>
        </div>
        <ThemeToggle />
      </div>
      <SeatInvoiceList />
    </div>
  );
}
