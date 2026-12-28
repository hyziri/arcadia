/**
 * Application data access layer.
 *
 * Exposes persistence modules and storage abstractions for domain data,
 * keeping storage details decoupled from services.
 */

export * from './git';
export { MAX_BATCH_SIZE } from './repository';
