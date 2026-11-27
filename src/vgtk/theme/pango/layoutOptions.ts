// Optional native Pango layout configuration, separate from legacy measure ABI.
import type {TextLayoutOptions} from '../textRasterizer.js';
export interface PangoTabStop {position:number;alignment?:number;decimal?:number}
export interface PangoLayoutOptions extends TextLayoutOptions {
 /** Signed logical pixels. Positive first-line, negative hanging indent. */
 indent?:number;
 /** Logical pixels between line logical rectangles. */
 spacing?:number;
 justify?:boolean;
 justifyLastLine?:boolean;
 autoDir?:boolean;
 tabs?:readonly PangoTabStop[];
}
