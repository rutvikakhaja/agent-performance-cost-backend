import {
  IsString, IsOptional, IsNumber, IsArray,
  IsIn, Min, Max, MinLength, MaxLength,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';

// Explicit DTO for each history message — avoids ValidationPipe stripping content
export class HistoryMessageDto {
  @IsIn(['user', 'assistant', 'system'])
  role: 'user' | 'assistant' | 'system';

  @IsString()
  content: string;
}

export class StreamRequestDto {
  @IsString()
  @MinLength(1)
  @MaxLength(8000)
  prompt: string;

  @IsOptional()
  @IsString()
  systemPrompt?: string;

  @IsOptional()
  @IsString()
  model?: string;

  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(2)
  temperature?: number;

  @IsOptional()
  @IsNumber()
  @Min(1)
  @Max(4096)
  maxTokens?: number;

  // FIX: ValidateNested + @Type ensures class-transformer reconstructs each
  // message object properly — ValidationPipe whitelist won't strip `content`
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => HistoryMessageDto)
  history?: HistoryMessageDto[];
}
