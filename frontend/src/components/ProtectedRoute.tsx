import { Navigate, useLocation } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';

interface ProtectedRouteProps {
  children: JSX.Element;
  adminOnly?: boolean;
  allowSeniorManager?: boolean;
}

export default function ProtectedRoute({
  children,
  adminOnly = false,
  allowSeniorManager = false,
}: ProtectedRouteProps) {
  const { user, isLoading } = useAuth();
  const location = useLocation();

  if (isLoading) {
    return (
      <div className="flex h-screen w-full items-center justify-center bg-slate-50">
        <div className="flex flex-col items-center gap-3">
          <div className="w-8 h-8 border-2 border-slate-300 border-t-slate-900 rounded-full animate-spin" />
          <span className="text-xs font-medium text-slate-500 uppercase tracking-wider">
            Loading Workspace...
          </span>
        </div>
      </div>
    );
  }

  if (!user) {
    return <Navigate to="/login" state={{ from: location }} replace />;
  }

  const canAccessAdmin =
    user.role === 'admin' || (allowSeniorManager && user.designation === 'senior_manager');

  if (adminOnly && !canAccessAdmin) {
    return (
      <div className="p-8 max-w-xl mx-auto mt-16 bg-white border border-rose-200 rounded-lg p-6 shadow-xs">
        <h2 className="text-base font-semibold text-rose-900">Access Restricted</h2>
        <p className="text-sm text-slate-600 mt-2">
          Administrator privileges are required to access this portal. Your current account ({user.email}) has standard user access.
        </p>
      </div>
    );
  }

  return children;
}
