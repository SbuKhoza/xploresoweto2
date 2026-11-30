// Wires the pieces into the one controller the app uses.
import { popupConfig } from "./popupConfig"
import { createFrequencyStore } from "./popupFrequency"
import { createPopupController } from "./popupController"

export const popupFrequency = createFrequencyStore()
export const popupController = createPopupController({ config: popupConfig, frequency: popupFrequency })
popupConfig.subscribe(() => popupController.onConfig())
