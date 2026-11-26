import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  Param,
  Patch,
  Post,
  Query,
  Req,
  UnauthorizedException,
} from '@nestjs/common'
import { RequireTenantPermission } from './authz.decorator'
import {
  CreateProductCategoryDto,
  CreateInventoryMovementDto,
  CreateInventoryCountDto,
  CreateProductDto,
  NextProductCodeQueryDto,
  UpdateProductCategoryDto,
  UpdateProductDto,
} from './product.dto'
import {
  INVENTORY_ADJUST_PERMISSION,
  INVENTORY_COUNT_APPROVE_PERMISSION,
  INVENTORY_COUNT_MANAGE_PERMISSION,
  INVENTORY_READ_PERMISSION,
  PRODUCT_MANAGE_PERMISSION,
  PRODUCT_READ_PERMISSION,
} from './product-permissions'
import { ProductService } from './product.service'

interface ProductRequest {
  user?: { userId?: unknown }
}

@Controller('tenants/:tenantId/branches/:branchId')
export class ProductController {
  constructor(private readonly products: ProductService) {}

  @RequireTenantPermission(PRODUCT_READ_PERMISSION)
  @Get('product-categories')
  listCategories(
    @Req() request: ProductRequest,
    @Param('tenantId') tenantId: string,
    @Param('branchId') branchId: string,
  ) {
    return this.products.listProductCategories(
      this.requireActorId(request),
      tenantId,
      branchId,
    )
  }

  @RequireTenantPermission(PRODUCT_MANAGE_PERMISSION)
  @Post('product-categories')
  createCategory(
    @Req() request: ProductRequest,
    @Param('tenantId') tenantId: string,
    @Param('branchId') branchId: string,
    @Body() input: CreateProductCategoryDto,
  ) {
    return this.products.createProductCategory(
      this.requireActorId(request),
      tenantId,
      branchId,
      input,
    )
  }

  @RequireTenantPermission(PRODUCT_MANAGE_PERMISSION)
  @Patch('product-categories/:categoryId')
  updateCategory(
    @Req() request: ProductRequest,
    @Param('tenantId') tenantId: string,
    @Param('branchId') branchId: string,
    @Param('categoryId') categoryId: string,
    @Body() input: UpdateProductCategoryDto,
  ) {
    return this.products.updateProductCategory(
      this.requireActorId(request),
      tenantId,
      branchId,
      categoryId,
      input,
    )
  }

  @RequireTenantPermission(PRODUCT_MANAGE_PERMISSION)
  @Delete('product-categories/:categoryId')
  deleteCategory(
    @Req() request: ProductRequest,
    @Param('tenantId') tenantId: string,
    @Param('branchId') branchId: string,
    @Param('categoryId') categoryId: string,
  ) {
    return this.products.deleteProductCategory(
      this.requireActorId(request),
      tenantId,
      branchId,
      categoryId,
    )
  }

  @RequireTenantPermission(PRODUCT_MANAGE_PERMISSION)
  @Get('products/next-code')
  nextCode(
    @Req() request: ProductRequest,
    @Param('tenantId') tenantId: string,
    @Param('branchId') branchId: string,
    @Query() query: NextProductCodeQueryDto,
  ) {
    return this.products.getNextProductSku(
      this.requireActorId(request),
      tenantId,
      branchId,
      query.type ?? 'FINISHED_GOOD',
    )
  }

  @RequireTenantPermission(PRODUCT_READ_PERMISSION)
  @Get('products')
  list(
    @Req() request: ProductRequest,
    @Param('tenantId') tenantId: string,
    @Param('branchId') branchId: string,
  ) {
    return this.products.listProducts(
      this.requireActorId(request),
      tenantId,
      branchId,
    )
  }

  @RequireTenantPermission(PRODUCT_MANAGE_PERMISSION)
  @Post('products')
  create(
    @Req() request: ProductRequest,
    @Param('tenantId') tenantId: string,
    @Param('branchId') branchId: string,
    @Body() input: CreateProductDto,
  ) {
    return this.products.createProduct(
      this.requireActorId(request),
      tenantId,
      branchId,
      input,
    )
  }

  @RequireTenantPermission(PRODUCT_MANAGE_PERMISSION)
  @Patch('products/:productId')
  update(
    @Req() request: ProductRequest,
    @Param('tenantId') tenantId: string,
    @Param('branchId') branchId: string,
    @Param('productId') productId: string,
    @Body() input: UpdateProductDto,
  ) {
    return this.products.updateProduct(
      this.requireActorId(request),
      tenantId,
      branchId,
      productId,
      input,
    )
  }

  @RequireTenantPermission(PRODUCT_MANAGE_PERMISSION)
  @Delete('products/:productId')
  delete(
    @Req() request: ProductRequest,
    @Param('tenantId') tenantId: string,
    @Param('branchId') branchId: string,
    @Param('productId') productId: string,
  ) {
    return this.products.deleteProduct(
      this.requireActorId(request),
      tenantId,
      branchId,
      productId,
    )
  }

  @RequireTenantPermission(INVENTORY_READ_PERMISSION)
  @Get('products/:productId/stock')
  stock(
    @Req() request: ProductRequest,
    @Param('tenantId') tenantId: string,
    @Param('branchId') branchId: string,
    @Param('productId') productId: string,
  ) {
    return this.products.getStock(
      this.requireActorId(request),
      tenantId,
      branchId,
      productId,
    )
  }

  @RequireTenantPermission(INVENTORY_READ_PERMISSION)
  @Get('products/:productId/movements')
  movements(
    @Req() request: ProductRequest,
    @Param('tenantId') tenantId: string,
    @Param('branchId') branchId: string,
    @Param('productId') productId: string,
  ) {
    return this.products.listMovements(
      this.requireActorId(request),
      tenantId,
      branchId,
      productId,
    )
  }

  @RequireTenantPermission(INVENTORY_READ_PERMISSION)
  @Get('inventory-counts')
  listInventoryCounts(
    @Req() request: ProductRequest,
    @Param('tenantId') tenantId: string,
    @Param('branchId') branchId: string,
  ) {
    return this.products.listInventoryCounts(
      this.requireActorId(request),
      tenantId,
      branchId,
    )
  }

  @RequireTenantPermission(INVENTORY_COUNT_MANAGE_PERMISSION)
  @Post('inventory-counts')
  createInventoryCount(
    @Req() request: ProductRequest,
    @Param('tenantId') tenantId: string,
    @Param('branchId') branchId: string,
    @Headers('idempotency-key') idempotencyKey: string,
    @Body() input: CreateInventoryCountDto,
  ) {
    return this.products.createInventoryCount(
      this.requireActorId(request),
      tenantId,
      branchId,
      idempotencyKey,
      input,
    )
  }

  @RequireTenantPermission(INVENTORY_COUNT_APPROVE_PERMISSION)
  @Post('inventory-counts/:countId/approve')
  approveInventoryCount(
    @Req() request: ProductRequest,
    @Param('tenantId') tenantId: string,
    @Param('branchId') branchId: string,
    @Param('countId') countId: string,
  ) {
    return this.products.approveInventoryCount(
      this.requireActorId(request),
      tenantId,
      branchId,
      countId,
    )
  }

  @RequireTenantPermission(INVENTORY_ADJUST_PERMISSION)
  @Post('products/:productId/movements')
  adjustInventory(
    @Req() request: ProductRequest,
    @Param('tenantId') tenantId: string,
    @Param('branchId') branchId: string,
    @Param('productId') productId: string,
    @Body() input: CreateInventoryMovementDto,
  ) {
    return this.products.createMovement(
      this.requireActorId(request),
      tenantId,
      branchId,
      productId,
      input,
    )
  }

  private requireActorId(request: ProductRequest): string {
    const userId = request.user?.userId
    if (typeof userId !== 'string' || userId.length === 0) {
      throw new UnauthorizedException('Authenticated user is required')
    }
    return userId
  }
}
