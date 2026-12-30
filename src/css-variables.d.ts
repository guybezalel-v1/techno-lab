/** Lets `style` carry CSS custom properties such as "--c". */
import 'react';

declare module 'react' {
  interface CSSProperties {
    [name: `--${string}`]: string | number | undefined;
  }
}
