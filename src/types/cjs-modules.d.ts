declare module "cookie" {
  export function parse(
    str: string,
    options?: { decode?: (value: string) => string },
  ): Record<string, string>;
}

declare module "cookie-signature" {
  export function sign(value: string, secret: string): string;
  export function unsign(value: string, secret: string): string | false;
}
