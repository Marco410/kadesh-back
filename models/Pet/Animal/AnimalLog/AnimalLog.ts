import { list } from "@keystone-6/core";
import {
  calendarDay,
  checkbox,
  relationship,
  select,
  text,
  timestamp,
} from "@keystone-6/core/fields";
import { animalChildAccess, validateAnimalChildOwner } from "../Animal.access";
import { ANIMAL_LOGS_OPTIONS } from "../../../../utils/constants/constants";
import { animalLogSlugAfterOperation } from "../Animal.hooks";
import { syncAnimalOutcomeFromLog } from "../Animal.outcome";
import { touchAnimalActivity } from "../Animal.followUp";
import { logAnimalLogActivity } from "../../../../utils/pet/petActivity";
import { fillCityFromCoordinates, stripUrls } from "../../../../utils/pet/animalReport";
import { syncAnimalLogFacebookComment } from "./AnimalLog.facebookComment";

export default list({
  access: animalChildAccess,
  hooks: {
    validateInput: validateAnimalChildOwner,
    resolveInput: async ({ resolvedData, operation }) => {
      const data = { ...resolvedData };
      const shouldFill =
        operation === "create" ||
        data.city !== undefined ||
        data.lat !== undefined ||
        data.lng !== undefined;
      if (!shouldFill) return data;
      const city = typeof data.city === "string" ? data.city : "";
      const lat = typeof data.lat === "string" ? data.lat : "";
      const lng = typeof data.lng === "string" ? data.lng : "";
      if (city.trim() || !lat.trim() || !lng.trim()) return data;
      const place = await fillCityFromCoordinates({
        city,
        state: typeof data.state === "string" ? data.state : "",
        country: typeof data.country === "string" ? data.country : "",
        neighborhood: typeof data.neighborhood === "string" ? data.neighborhood : "",
        postalCode: typeof data.postalCode === "string" ? data.postalCode : "",
        lat,
        lng,
      });
      data.city = place.city;
      if (!String(data.state || "").trim()) data.state = place.state;
      if (!String(data.country || "").trim()) data.country = place.country;
      if (!String(data.neighborhood || "").trim()) data.neighborhood = place.neighborhood;
      if (!String(data.postalCode || "").trim()) data.postalCode = place.postalCode;
      return data;
    },
    afterOperation: async (args: any) => {
      await animalLogSlugAfterOperation.afterOperation(args);
      // Desenlace del caso (`Animal.outcome`): se llena con una bitácora final y se limpia al reabrir.
      await syncAnimalOutcomeFromLog(args);
      // Novedades del caso: reinicia los recordatorios de seguimiento y lo regresa al mapa.
      await touchAnimalActivity(args);
      // Actividad de Kadesh Pet: cambio de estado o bitácora borrada.
      void logAnimalLogActivity(args);
      // Comentario en el post de Facebook del animal (si ya tiene post). No frena la operación.
      void syncAnimalLogFacebookComment(args);
    },
  },
  fields: {
    animal: relationship({
      ref: "Animal.logs",
    }),
    status: select({
      defaultValue: "Registrado",
      options: ANIMAL_LOGS_OPTIONS,
    }),
    // Could be a different date when lost
    date_status: timestamp({
      defaultValue: {
        kind: "now",
      },
    }),
    notes: text({
      ui: { displayMode: "textarea" },
    }),
    lat: text(),
    lng: text(),
    address: text(),
    city: text(),
    state: text(),
    country: text(),
    neighborhood: text({
      ui: {
        description: "Colonia que resolvió el mapa. No se usa en el título ni en el slug.",
      },
    }),
    postalCode: text({
      ui: {
        description: "Código postal del mapa. No define el municipio.",
      },
    }),
    placeLabel: text({
      // Sin links: un link de Google Maps pegado aquí salía en el título, el slug y Facebook.
      hooks: {
        resolveInput: ({ resolvedData, fieldKey }: any) => {
          const value = resolvedData[fieldKey];
          return typeof value === "string" ? stripUrls(value) : value;
        },
      },
      ui: {
        description: "Lugar que escribió quien reporta. Es el que sale en el título y el slug.",
      },
    }),
    last_seen: checkbox(),
    /** Comentario que dejó este registro en el post de Facebook del animal (se borra con el registro). */
    facebookCommentId: text({
      ui: {
        itemView: { fieldMode: "read" },
        description: "Id del comentario en el post de la Página de Facebook de Pet",
      },
    }),
    createdAt: timestamp({
      defaultValue: {
        kind: "now",
      },
    }),
  },
});
