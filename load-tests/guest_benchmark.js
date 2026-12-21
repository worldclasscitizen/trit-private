import { optionsFor, run } from './lib/runtime.js'

export const options = optionsFor('guest')

export default function () {
  run('guest')
}
