import { optionsFor, run } from './lib/runtime.js'

export const options = optionsFor('pipeline')

export default function () {
  run('pipeline')
}
