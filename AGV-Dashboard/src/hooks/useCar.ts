import { useSyncExternalStore } from "react";
import { carStore } from "../lib/carStore";

export function useCar() {
  return useSyncExternalStore(carStore.subscribe, carStore.getState);
}

export { carStore };
