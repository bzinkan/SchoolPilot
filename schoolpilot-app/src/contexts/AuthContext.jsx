import { createContext, useContext, useState, useEffect, useCallback, useRef } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import api, { setApiToken } from '../shared/utils/api';
import { finishBeforeSignOut } from '../lib/beforeSignOut';
import { saveToken, loadToken, clearToken } from '../native/storage';
import { clearMyDeskQueries } from '../products/classpilot/lib/myDeskModel';

const AuthContext = createContext(null);

const GOPILOT_ROLE_PRIORITY = {
  admin: 5,
  school_admin: 4,
  office_staff: 3,
  teacher: 2,
  parent: 1,
};

function effectiveGoPilotRole(membership) {
  return membership?.gopilotRole || membership?.role || '';
}

function selectMembershipForSchool(memberships, activeSchoolId) {
  const schoolMemberships = memberships.filter((m) => m.schoolId === activeSchoolId);
  if (schoolMemberships.length <= 1) return schoolMemberships[0] || null;
  return [...schoolMemberships].sort((a, b) => {
    const roleDelta =
      (GOPILOT_ROLE_PRIORITY[effectiveGoPilotRole(b)] || 0) -
      (GOPILOT_ROLE_PRIORITY[effectiveGoPilotRole(a)] || 0);
    if (roleDelta !== 0) return roleDelta;
    return (a.id || '').localeCompare(b.id || '');
  })[0];
}

export function AuthProvider({ children }) {
  const queryClient = useQueryClient();
  const [user, setUser] = useState(null);
  const [memberships, setMemberships] = useState([]);
  const [licenses, setLicenses] = useState({});
  const [schoolSelectionRequired, setSchoolSelectionRequired] = useState(false);
  const [loading, setLoading] = useState(true);
  const [privateNotebookAuthReady, setPrivateNotebookAuthReady] = useState(false);
  const [activeSchoolId, setActiveSchoolId] = useState(
    () => localStorage.getItem('sp_activeSchoolId') || null
  );
  const activeSchoolIdRef = useRef(activeSchoolId);
  // Token kept in memory only — never persisted to localStorage (XSS protection)
  const [token, setToken] = useState(null);
  const [secureStorageError, setSecureStorageError] = useState(null);
  const tokenRef = useRef(null);
  const authRequestIdRef = useRef(0);
  const privateNotebookIdentityRef = useRef(null);

  const publishToken = useCallback((nextToken) => {
    const normalizedToken = nextToken || null;
    if (tokenRef.current !== normalizedToken) { clearMyDeskQueries(queryClient); setPrivateNotebookAuthReady(false); }
    tokenRef.current = normalizedToken;
    setApiToken(normalizedToken);
    setToken(normalizedToken);
  }, [queryClient]);

  const acceptToken = useCallback(async (nextToken) => {
    try {
      if (nextToken) {
        await saveToken(nextToken);
        publishToken(nextToken);
      } else {
        // Clear memory first, then require the native secure store to confirm
        // removal. A storage failure remains visible and blocks sign-in.
        publishToken(null);
        await clearToken();
      }
      setSecureStorageError(null);
    } catch (error) {
      publishToken(null);
      if (error?.code === 'NATIVE_SECURE_STORAGE_UNAVAILABLE') {
        setSecureStorageError(error.message);
      }
      throw error;
    }
  }, [publishToken]);

  const selectActiveSchool = useCallback((schoolId) => {
    const normalizedSchoolId = schoolId || null;
    if (activeSchoolIdRef.current !== normalizedSchoolId) { clearMyDeskQueries(queryClient); setPrivateNotebookAuthReady(false); }
    activeSchoolIdRef.current = normalizedSchoolId;
    setActiveSchoolId(normalizedSchoolId);
    if (normalizedSchoolId) {
      localStorage.setItem('sp_activeSchoolId', normalizedSchoolId);
    } else {
      localStorage.removeItem('sp_activeSchoolId');
    }
  }, [queryClient]);

  const fetchUser = useCallback(async ({ throwOnError = false } = {}) => {
    const requestId = ++authRequestIdRef.current;
    const isLatestRequest = () => requestId === authRequestIdRef.current;
    try {
      // On native, restore persisted token before first API call
      if (!tokenRef.current) {
        const stored = await loadToken();
        if (!isLatestRequest()) return null;
        setSecureStorageError(null);
        if (stored) {
          publishToken(stored);
        }
      }

      const requestedToken = tokenRef.current;
      const res = await api.get('/auth/me');
      if (!isLatestRequest() || tokenRef.current !== requestedToken) return null;
      const nextMemberships = res.data.memberships || [];

      // Publish the JWT synchronously before exposing authenticated UI. Child
      // dashboards issue requests as soon as `user` becomes available.
      if (res.data.token) {
        await acceptToken(res.data.token);
      } else if (res.data.user?.impersonating) {
        await acceptToken(null);
      }
      if (!isLatestRequest()) return null;

      const selectedSchoolId = activeSchoolIdRef.current;
      const selectedSchoolIsValid =
        selectedSchoolId && nextMemberships.some((m) => m.schoolId === selectedSchoolId);
      const resolvedSchoolId = nextMemberships.some(
        (m) => m.schoolId === res.data.activeSchoolId
      )
        ? res.data.activeSchoolId
        : null;

      const serverRequiresSchoolSelection = res.data.schoolSelectionRequired === true;

      // Multi-school identities must make an explicit selection before product
      // routes mount. A previously selected valid school is sent in X-School-Id
      // and therefore resolves above without entering this state.
      if (serverRequiresSchoolSelection) {
        selectActiveSchool(null);
      } else if (resolvedSchoolId) {
        selectActiveSchool(resolvedSchoolId);
      } else if ((!selectedSchoolId || !selectedSchoolIsValid) && nextMemberships.length > 0) {
        selectActiveSchool(nextMemberships[0].schoolId);
      } else if (nextMemberships.length === 0) {
        selectActiveSchool(null);
      }

      // Repair the selected tenant before exposing the authenticated user.
      // Product routes mount immediately when `user` becomes available.
      const privateNotebookIdentity = JSON.stringify([res.data.user?.id, activeSchoolIdRef.current, Boolean(res.data.user?.impersonating)]);
      if (privateNotebookIdentityRef.current !== privateNotebookIdentity) clearMyDeskQueries(queryClient);
      privateNotebookIdentityRef.current = privateNotebookIdentity;
      setPrivateNotebookAuthReady(true);
      setUser(res.data.user);
      setMemberships(nextMemberships);
      setLicenses(res.data.licenses || {});
      setSchoolSelectionRequired(serverRequiresSchoolSelection);
      return res.data;
    } catch (error) {
      if (!isLatestRequest()) return null;
      // Authentication state must be cleared even when the native secure store
      // cannot confirm token removal. The visible storage error then keeps the
      // staff sign-in surface fail-closed instead of leaving stale UI mounted.
      clearMyDeskQueries(queryClient);
      privateNotebookIdentityRef.current = null;
      setPrivateNotebookAuthReady(false);
      setUser(null);
      setMemberships([]);
      setLicenses({});
      setSchoolSelectionRequired(false);
      if (error?.code === 'NATIVE_SECURE_STORAGE_UNAVAILABLE') {
        publishToken(null);
        setSecureStorageError(error.message);
      }
      if ([401, 403].includes(error.response?.status)) {
        try {
          await acceptToken(null);
        } catch (storageError) {
          if (storageError?.code !== 'NATIVE_SECURE_STORAGE_UNAVAILABLE') throw storageError;
          if (throwOnError) throw storageError;
          return null;
        }
        if (error.response?.status === 403) selectActiveSchool(null);
      }
      if (throwOnError) throw error;
      return null;
    } finally {
      if (isLatestRequest()) setLoading(false);
    }
  }, [acceptToken, publishToken, selectActiveSchool, queryClient]);

  useEffect(() => {
    fetchUser();
  }, [fetchUser]);

  const login = async (email, password, options = {}) => {
    // `client` lets the server apply the per-school staff password policy:
    // the GoPilot native app keeps password sign-in (no Google there), the
    // web app may be told to use Google only.
    const res = await api.post('/auth/login', {
      email,
      password,
      ...(options.client ? { client: options.client } : {}),
    });

    // Axios uses a module-level in-memory token. Publish it before any state
    // update can mount protected routes or before /auth/me is requested.
    if (res.data.token) {
      await acceptToken(res.data.token);
    }

    if (!res.data.schoolSelectionRequired && res.data.memberships?.length > 0) {
      selectActiveSchool(res.data.memberships[0].schoolId);
    } else if (res.data.schoolSelectionRequired) {
      selectActiveSchool(null);
      setSchoolSelectionRequired(true);
    }

    // Refetch to get licenses before exposing authenticated product routes.
    await fetchUser({ throwOnError: true });
    return res.data;
  };

  const logout = async () => {
    authRequestIdRef.current += 1;
    clearMyDeskQueries(queryClient);
    privateNotebookIdentityRef.current = null;
    setPrivateNotebookAuthReady(false);
    setLoading(true);
    await finishBeforeSignOut();
    try {
      await api.post('/auth/logout');
    } catch {
      // ignore
    }
    setUser(null);
    setMemberships([]);
    setLicenses({});
    setSchoolSelectionRequired(false);
    selectActiveSchool(null);
    try { await acceptToken(null); } finally { setLoading(false); }
  };

  const stopImpersonating = async () => {
    authRequestIdRef.current += 1;
    clearMyDeskQueries(queryClient);
    setLoading(true);
    try {
      await acceptToken(null);
      const res = await api.post('/super-admin/stop-impersonate');
      await fetchUser();
      return res.data;
    } finally { setLoading(false); }
  };

  const switchSchool = async (schoolId) => {
    // Product entitlements belong to the selected tenant. Hide product UI
    // synchronously so controls from the previous school cannot be used while
    // the new tenant's /auth/me response is still in flight.
    setLicenses({});
    setLoading(true);
    selectActiveSchool(schoolId);
    queryClient.clear();
    // Refetch to get new school's licenses
    await fetchUser({ throwOnError: true });
  };

  const activeMembership = selectMembershipForSchool(memberships, activeSchoolId);

  return (
    <AuthContext.Provider
      value={{
        user,
        token,
        memberships,
        licenses,
        loading,
        privateNotebookAuthReady,
        login,
        logout,
        stopImpersonating,
        switchSchool,
        activeSchoolId,
        activeMembership,
        schoolSelectionRequired,
        refetchUser: fetchUser,
        acceptToken,
        secureStorageError,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

// eslint-disable-next-line react-refresh/only-export-components
export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used within AuthProvider');
  return ctx;
}
