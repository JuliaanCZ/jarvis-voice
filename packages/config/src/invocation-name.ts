// Reglas de nombre de invocación de Alexa: fuentes A1 y A2 en docs/PLAN.md §14.

const RESERVED = new Set(['alexa', 'amazon', 'echo', 'computer', 'skill', 'app']);

// Lista conservadora propia de palabras de lanzamiento.
const LAUNCH_WORDS = new Set(
  (
    'abre abrir inicia iniciar empieza empezar comienza comenzar pregunta preguntar pide pedir ' +
    'dile decir usa usar habla hablar ejecuta ejecutar carga cargar'
  ).split(' '),
);

const ARTICLES_AND_PREPOSITIONS = new Set(
  (
    'el la los las lo un una unos unas al del a ante bajo con contra de desde durante en entre ' +
    'hacia hasta mediante para por según sin sobre tras'
  ).split(' '),
);

/** Devuelve el primer error, en el orden de las reglas, o undefined si el nombre vale. */
export function checkInvocationName(name: string): string | undefined {
  const normalized = name.normalize('NFC');
  if (normalized !== normalized.toLowerCase()) {
    return 'el nombre de invocación debe ir en minúsculas';
  }
  if (/\p{Number}/u.test(normalized)) {
    return 'el nombre de invocación no puede contener dígitos; escríbelos con letras';
  }
  if (!/^[a-záéíóúüñ]+( [a-záéíóúüñ]+)*$/.test(normalized)) {
    return 'el nombre de invocación solo admite letras y espacios';
  }

  const words = normalized.split(' ');
  if (words.length < 2) {
    return 'el nombre de invocación debe tener al menos dos palabras';
  }
  const reserved = words.find((word) => RESERVED.has(word));
  if (reserved) {
    return `el nombre de invocación no puede contener la palabra reservada «${reserved}»`;
  }
  const launch = words.find((word) => LAUNCH_WORDS.has(word));
  if (launch) {
    return `el nombre de invocación no puede contener la palabra de lanzamiento «${launch}»`;
  }
  if (words.length === 2) {
    const particle = words.find((word) => ARTICLES_AND_PREPOSITIONS.has(word));
    if (particle) {
      return `en un nombre de dos palabras ninguna puede ser artículo o preposición («${particle}»)`;
    }
  }
  return undefined;
}
