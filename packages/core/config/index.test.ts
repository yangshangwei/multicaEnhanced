// @vitest-environment node
import { afterEach, describe, expect, it } from "vitest";
import { configStore } from "./index";

afterEach(() => configStore.setState(configStore.getInitialState()));

describe("daemon setup config", () => {
  it("clears platform overrides when a later config omits them", () => {
    configStore.getState().setDaemonConfig({
      daemonServerUrl: "https://api.internal",
      daemonAppUrl: "https://app.internal",
      cliInstallCommand: "legacy installer",
      cliInstallCommands: { windows: "windows installer", linux: "linux installer" },
    });
    configStore.getState().setDaemonConfig({
      cliInstallCommands: { macos: "macos installer" },
    });
    expect(configStore.getState()).toMatchObject({
      daemonServerUrl: "",
      daemonAppUrl: "",
      cliInstallCommand: "",
      cliInstallCommands: { macos: "macos installer" },
    });
    configStore.getState().setDaemonConfig({});
    expect(configStore.getState().cliInstallCommands).toEqual({});
  });
});

describe("password remember-me capability config", () => {
  it("defaults to false, enables only when explicitly true, and resets when omitted", () => {
    expect(configStore.getState().passwordRememberMeSupported).toBe(false);

    configStore.getState().setAuthConfig({
      allowSignup: false,
      authMode: "password",
      passwordAuthAvailable: true,
      passwordRememberMeSupported: true,
    });
    expect(configStore.getState().passwordRememberMeSupported).toBe(true);

    configStore.getState().setAuthConfig({
      allowSignup: false,
      authMode: "password",
      passwordAuthAvailable: true,
    });
    expect(configStore.getState().passwordRememberMeSupported).toBe(false);
  });
});
