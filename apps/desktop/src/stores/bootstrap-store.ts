import { create } from "zustand";

type BootstrapStatus = "loading" | "ready" | "failed";

interface BootstrapState {
  attempt: number;
  failureMessage: string;
  status: BootstrapStatus;
}

interface BootstrapActions {
  retry: () => void;
  setStatus: (status: BootstrapStatus) => void;
  setFailureMessage: (failureMessage: string) => void;
}

/** Holds process bootstrap state outside React so route mounting cannot reset a retry. */
export const useBootstrapStore = create<BootstrapState & BootstrapActions>()((set) => ({
  attempt: 0,
  failureMessage: "",
  status: "loading",
  retry: () => set((state) => ({ attempt: state.attempt + 1 })),
  setStatus: (status) => set({ status }),
  setFailureMessage: (failureMessage) => set({ failureMessage }),
}));
