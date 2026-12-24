import { Module } from '@nestjs/common';

/**
 * Worker root module. BullMQ processors register here as their phases land.
 * This app never opens an HTTP port.
 */
@Module({})
export class WorkerModule {}
