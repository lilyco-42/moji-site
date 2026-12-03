import type { CSSProperties, HTMLAttributes, Ref } from "react";

type AltchaWidgetAttributes = HTMLAttributes<HTMLElement> & {
  challenge?: string;
  auto?: "off" | "onfocus" | "onload" | "onsubmit";
  display?: "bar" | "floating" | "invisible" | "modal" | "standard";
  language?: string;
  name?: string;
  theme?: string;
  type?: string;
  workers?: number | string;
  configuration?: string;
  form?: string;
  ref?: Ref<HTMLElement>;
  style?: CSSProperties;
};

declare global {
  namespace JSX {
    interface IntrinsicElements {
      "altcha-widget": AltchaWidgetAttributes;
    }
  }
}

declare module "react" {
  namespace JSX {
    interface IntrinsicElements {
      "altcha-widget": AltchaWidgetAttributes;
    }
  }
}

declare module "react/jsx-runtime" {
  namespace JSX {
    interface IntrinsicElements {
      "altcha-widget": AltchaWidgetAttributes;
    }
  }
}

export {};
