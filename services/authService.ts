/**
 * services/authService.ts
 * ---------------------------------------------------------------------
 * Autenticación REAL con Supabase Auth (email + contraseña).
 * Reemplaza el flag falso `sc_pro_admin_session` de localStorage.
 *
 * Requiere VITE_SUPABASE_URL y VITE_SUPABASE_ANON_KEY en .env.local
 * (las mismas que usa services/supabase.ts).
 */

import { supabase } from './supabase';
import type { Session } from '@supabase/supabase-js';

/**
 * 19-dic-2026: `signInWithPassword` no tiene timeout propio. En móvil, con
 * señal débil o Supabase caído, la promesa queda pendiente para siempre y el
 * botón se queda en «Autenticando Acceso…» (el usuario no vuelve a ver nada).
 * Envolvemos en una carrera con timeout para que el login nunca se cuelgue:
 * pasado el límite devuelve un error (el formulario vuelve a quedar usable).
 */
const AUTH_TIMEOUT_MS = 15000;

function withTimeout<T>(promise: Promise<T>, ms: number, errorMsg: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(new Error(errorMsg));
    }, ms);
    promise.then(
      (value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

export const authService = {
  /** Inicia sesión con email + contraseña (con timeout para no colgarse). */
  async signIn(email: string, password: string) {
    try {
      return await withTimeout(
        supabase.auth.signInWithPassword({ email, password }),
        AUTH_TIMEOUT_MS,
        'La conexión con el servidor de acceso tardó demasiado. Verifica tu internet e inténtalo de nuevo.',
      );
    } catch (e: any) {
      return { data: { user: null, session: null }, error: { message: e?.message || 'No se pudo conectar con el servidor de acceso.' } } as any;
    }
  },

  /** Cierra la sesión local y revoca el token. */
  async signOut() {
    return supabase.auth.signOut();
  },

  /** Devuelve la sesión activa (si existe). */
  async getSession(): Promise<Session | null> {
    const { data } = await supabase.auth.getSession();
    return data.session;
  },

  /**
   * Se suscribe a cambios de sesión (login/logout/refresh).
   * Devuelve la suscripción para poder cancelarla con .unsubscribe().
   */
  onAuthStateChange(callback: (session: Session | null) => void) {
    const { data } = supabase.auth.onAuthStateChange((_event, session) => {
      callback(session);
    });
    return data.subscription;
  },
};
