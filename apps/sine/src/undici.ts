// Derived from T3 Code (MIT License, see LICENSES/T3-Code-MIT.txt).
// Native Sine bundles pure-JS undici directly so startup needs no external npm require.
import * as Undici from "undici";

export const loadUndici = () => Undici;
