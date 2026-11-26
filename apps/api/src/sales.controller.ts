import {
  Body,
  Controller,
  Get,
  Headers,
  Param,
  Post,
  Query,
  Req,
  UnauthorizedException,
} from '@nestjs/common'
import { RequireTenantPermission } from './authz.decorator'
import {
  SALES_CREATE_PERMISSION,
  SALES_READ_PERMISSION,
  SALES_RETURN_PERMISSION,
} from './product-permissions'
import { CreateSaleDto, CreateSaleReturnDto } from './sales.dto'
import { SalesService } from './sales.service'

interface SalesRequest {
  user?: { userId?: unknown }
}

@Controller('tenants/:tenantId/branches/:branchId/sales')
export class SalesController {
  constructor(private readonly sales: SalesService) {}

  @RequireTenantPermission(SALES_CREATE_PERMISSION)
  @Get('catalog')
  catalog(
    @Req() request: SalesRequest,
    @Param('tenantId') tenantId: string,
    @Param('branchId') branchId: string,
  ) {
    return this.sales.getCatalog(this.requireActorId(request), tenantId, branchId)
  }

  @RequireTenantPermission(SALES_CREATE_PERMISSION)
  @Post()
  create(
    @Req() request: SalesRequest,
    @Param('tenantId') tenantId: string,
    @Param('branchId') branchId: string,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Body() input: CreateSaleDto,
  ) {
    return this.sales.createSale(
      this.requireActorId(request),
      tenantId,
      branchId,
      idempotencyKey ?? '',
      input,
    )
  }

  @RequireTenantPermission(SALES_CREATE_PERMISSION)
  @Get('customers')
  searchCustomers(
    @Req() request: SalesRequest,
    @Param('tenantId') tenantId: string,
    @Param('branchId') branchId: string,
    @Query('search') search: string | undefined,
  ) {
    return this.sales.searchCustomers(
      this.requireActorId(request),
      tenantId,
      branchId,
      search ?? '',
    )
  }

  @RequireTenantPermission(SALES_READ_PERMISSION)
  @Get()
  list(
    @Req() request: SalesRequest,
    @Param('tenantId') tenantId: string,
    @Param('branchId') branchId: string,
  ) {
    return this.sales.listSales(
      this.requireActorId(request),
      tenantId,
      branchId,
    )
  }

  @RequireTenantPermission(SALES_READ_PERMISSION)
  @Get(':saleId')
  get(
    @Req() request: SalesRequest,
    @Param('tenantId') tenantId: string,
    @Param('branchId') branchId: string,
    @Param('saleId') saleId: string,
  ) {
    return this.sales.getSale(
      this.requireActorId(request),
      tenantId,
      branchId,
      saleId,
    )
  }

  @RequireTenantPermission(SALES_RETURN_PERMISSION)
  @Post(':saleId/return')
  returnSale(
    @Req() request: SalesRequest,
    @Param('tenantId') tenantId: string,
    @Param('branchId') branchId: string,
    @Param('saleId') saleId: string,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Body() input: CreateSaleReturnDto,
  ) {
    return this.sales.returnFullSale(
      this.requireActorId(request),
      tenantId,
      branchId,
      saleId,
      idempotencyKey ?? '',
      input,
    )
  }

  private requireActorId(request: SalesRequest): string {
    const userId = request.user?.userId
    if (typeof userId !== 'string' || userId.length === 0) {
      throw new UnauthorizedException('Authenticated user is required')
    }
    return userId
  }
}
