// bte-projection unpacks its data with Node's Buffer, which browsers lack. Must be imported before it.
import { Buffer } from 'buffer/'

Object.assign(globalThis, { Buffer })
