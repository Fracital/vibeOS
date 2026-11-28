// the tray loads the shared pixbuf scaler through this module so the lazy
// import boundary sits outside the vgtk-pixops chunk, which must stay
// import free (astro.config.mjs pixopsChunk), and so the Node unit tests
// never load the vgtk theme modules, whose imports have no extensions.
export {scalePixbuf} from '../../../../vgtk/theme/pixops';
export {encodePixbufPng} from '../../../../vgtk/theme/pixbufPng';
