import { motion, AnimatePresence } from 'motion/react';
import { Plus, Minus, Trash2, ShoppingBag, CheckCircle } from 'lucide-react';
import type { CartItem } from '../App';
import { ImageWithFallback } from './figma/ImageWithFallback';

interface ShoppingCartProps {
  items: CartItem[];
  onUpdateQuantity: (id: string, quantity: number) => void;
  onRemoveItem: (id: string) => void;
  onClearCart: () => void;
  onAddMessage: (text: string, type: 'customer' | 'assistant') => string;
}

export function ShoppingCart({
  items,
  onUpdateQuantity,
  onRemoveItem,
  onClearCart,
  onAddMessage,
}: ShoppingCartProps) {
  const total = items.reduce((sum, item) => sum + item.price * item.quantity, 0);
  const totalItems = items.reduce((sum, item) => sum + item.quantity, 0);

  const handleCheckout = () => {
    if (items.length === 0) {
      return;
    }

    onAddMessage('我要结账', 'customer');
    
    setTimeout(() => {
      const itemsList = items.map(item => `${item.name} x${item.quantity}`).join('、');
      onAddMessage(
        `好的！您一共点了${itemsList}，总计${total}元。感谢您的光临！订单已提交。`,
        'assistant'
      );
      onClearCart();
    }, 500);
  };

  return (
    <div className="w-[480px] bg-white shadow-2xl flex flex-col rounded-3xl overflow-hidden">
      {/* 购物车头部 */}
      <div className="p-6 border-b border-gray-200">
        <div className="flex items-center justify-between mb-2">
          <div className="flex items-center gap-3">
            <ShoppingBag className="w-8 h-8 text-orange-500" />
            <h2 className="text-2xl text-gray-900">购物车</h2>
          </div>
          {totalItems > 0 && (
            <motion.div
              initial={{ scale: 0 }}
              animate={{ scale: 1 }}
              className="w-8 h-8 bg-orange-500 text-white rounded-full flex items-center justify-center"
            >
              {totalItems}
            </motion.div>
          )}
        </div>
        {items.length > 0 && (
          <button
            onClick={onClearCart}
            className="text-sm text-red-500 hover:text-red-600"
          >
            清空购物车
          </button>
        )}
      </div>

      {/* 购物车项目列表 */}
      <div className="flex-1 overflow-y-auto p-6">
        <AnimatePresence mode="popLayout">
          {items.length === 0 ? (
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              className="h-full flex flex-col items-center justify-center text-gray-400"
            >
              <ShoppingBag className="w-24 h-24 mb-4" strokeWidth={1} />
              <p>购物车还是空的</p>
              <p className="text-sm">快和数字人聊聊，点些好吃的吧！</p>
            </motion.div>
          ) : (
            <div className="space-y-4">
              {items.map((item) => (
                <motion.div
                  key={item.id}
                  layout
                  initial={{ opacity: 0, x: 20 }}
                  animate={{ opacity: 1, x: 0 }}
                  exit={{ opacity: 0, x: -20 }}
                  className="bg-gray-50 rounded-2xl p-4 flex gap-4"
                >
                  <ImageWithFallback
                    src={item.image}
                    alt={item.name}
                    className="w-20 h-20 object-cover rounded-xl"
                  />
                  
                  <div className="flex-1 flex flex-col">
                    <h3 className="text-gray-900 mb-1">{item.name}</h3>
                    <p className="text-orange-600 mb-2">¥{item.price}</p>

                    {item.details && (
                      <p className="text-xs text-gray-600 leading-snug break-words mb-2">
                        {item.details}
                      </p>
                    )}
                    
                    <div className="flex items-center justify-between mt-auto">
                      {/* 数量控制 */}
                      <div className="flex items-center gap-2">
                        <motion.button
                          whileHover={{ scale: 1.1 }}
                          whileTap={{ scale: 0.9 }}
                          onClick={() => onUpdateQuantity(item.id, item.quantity - 1)}
                          className="w-8 h-8 bg-white rounded-full flex items-center justify-center shadow hover:shadow-md"
                        >
                          <Minus className="w-4 h-4 text-gray-600" />
                        </motion.button>
                        
                        <span className="w-8 text-center text-gray-900">{item.quantity}</span>
                        
                        <motion.button
                          whileHover={{ scale: 1.1 }}
                          whileTap={{ scale: 0.9 }}
                          onClick={() => onUpdateQuantity(item.id, item.quantity + 1)}
                          className="w-8 h-8 bg-white rounded-full flex items-center justify-center shadow hover:shadow-md"
                        >
                          <Plus className="w-4 h-4 text-gray-600" />
                        </motion.button>
                      </div>

                      {/* 删除按钮 */}
                      <motion.button
                        whileHover={{ scale: 1.1 }}
                        whileTap={{ scale: 0.9 }}
                        onClick={() => onRemoveItem(item.id)}
                        className="w-8 h-8 bg-red-500 text-white rounded-full flex items-center justify-center hover:bg-red-600"
                      >
                        <Trash2 className="w-4 h-4" />
                      </motion.button>
                    </div>
                  </div>
                </motion.div>
              ))}
            </div>
          )}
        </AnimatePresence>
      </div>

      {/* 结算区域 */}
      <div className="p-6 border-t border-gray-200 bg-gray-50">
        <div className="mb-4">
          <div className="flex justify-between mb-2">
            <span className="text-gray-600">商品总数</span>
            <span className="text-gray-900">{totalItems} 件</span>
          </div>
          <div className="flex justify-between">
            <span className="text-gray-900">总计</span>
            <span className="text-2xl text-orange-600">¥{total}</span>
          </div>
        </div>

        <motion.button
          whileHover={{ scale: items.length > 0 ? 1.02 : 1 }}
          whileTap={{ scale: items.length > 0 ? 0.98 : 1 }}
          onClick={handleCheckout}
          disabled={items.length === 0}
          className={`w-full py-4 rounded-full flex items-center justify-center gap-2 transition-colors ${
            items.length > 0
              ? 'bg-orange-500 text-white hover:bg-orange-600'
              : 'bg-gray-300 text-gray-500 cursor-not-allowed'
          }`}
        >
          <CheckCircle className="w-5 h-5" />
          <span>结算订单</span>
        </motion.button>
      </div>
    </div>
  );
}
