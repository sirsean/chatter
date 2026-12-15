import { useEffect, useState } from "react";
import { registerServiceWorker } from "../push";

export function useAppUpdate() {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    if (!navigator.serviceWorker) return;
    let controlled = !!navigator.serviceWorker.controller;
    let interacted = false;
    const interact = () => { interacted = true; };
    const activated = () => {
      if (controlled) {
        if (!interacted && location.pathname === "/") location.reload();
        else setReady(true);
      }
      controlled = true;
    };
    const check = () => {
      if (document.visibilityState === "visible" && navigator.onLine) {
        void navigator.serviceWorker.getRegistration().then((reg) => reg?.update()).catch(() => {});
      }
    };
    window.addEventListener("pointerdown", interact);
    window.addEventListener("keydown", interact);
    window.addEventListener("online", check);
    document.addEventListener("visibilitychange", check);
    navigator.serviceWorker.addEventListener("controllerchange", activated);
    void registerServiceWorker().then((reg) => {
      if (reg?.active && !reg.installing) check();
    });
    const timer = setInterval(check, 15 * 60_000);
    return () => {
      clearInterval(timer);
      window.removeEventListener("pointerdown", interact);
      window.removeEventListener("keydown", interact);
      window.removeEventListener("online", check);
      document.removeEventListener("visibilitychange", check);
      navigator.serviceWorker.removeEventListener("controllerchange", activated);
    };
  }, []);
  return ready;
}
