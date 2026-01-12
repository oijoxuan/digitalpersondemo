import React, { useState } from 'react';
import { DigitalAssistant } from './components/DigitalAssistant';
import { ShoppingCart } from './components/ShoppingCart';

export interface CartItem {
  id: string;
  name: string;
  price: number;
  quantity: number;
  image: string;
  details?: string;
}

export interface Message {
  id: string;
  type: 'customer' | 'assistant';
  text: string;
  timestamp: Date;
}

export default function App() {
  const [cartItems, setCartItems] = useState<CartItem[]>([]);
  const [messages, setMessages] = useState<Message[]>([
    {
      id: '1',
      type: 'assistant',
      text: '您好！欢迎光临，我是您的点餐助手。请问您想吃点什么？',
      timestamp: new Date(),
    },
  ]);

  const addToCart = (item: Omit<CartItem, 'quantity'>) => {
    setCartItems((prev) => {
      const existing = prev.find((i) => i.id === item.id);
      if (existing) {
        return prev.map((i) =>
          i.id === item.id ? { ...i, quantity: i.quantity + 1 } : i
        );
      }
      return [...prev, { ...item, quantity: 1 }];
    });
  };

  const upsertCartItem = (item: Omit<CartItem, 'quantity'>, quantity: number) => {
    setCartItems((prev) => {
      const existing = prev.find((i) => i.id === item.id);
      if (existing) {
        return prev.map((i) => (i.id === item.id ? { ...i, ...item, quantity } : i));
      }
      return [...prev, { ...item, quantity }];
    });
  };

  const updateQuantity = (id: string, quantity: number) => {
    if (quantity <= 0) {
      setCartItems((prev) => prev.filter((item) => item.id !== id));
    } else {
      setCartItems((prev) =>
        prev.map((item) => (item.id === id ? { ...item, quantity } : item))
      );
    }
  };

  const removeFromCart = (id: string) => {
    setCartItems((prev) => prev.filter((item) => item.id !== id));
  };

  const clearCart = () => {
    setCartItems([]);
  };

  const addMessage = (text: string, type: 'customer' | 'assistant') => {
    const id =
      globalThis.crypto?.randomUUID?.() ??
      `${Date.now()}-${Math.random().toString(16).slice(2)}`;
    const newMessage: Message = {
      id,
      type,
      text,
      timestamp: new Date(),
    };
    setMessages((prev) => [...prev, newMessage]);
    return id;
  };

  const updateMessage = (id: string, patch: Partial<Pick<Message, 'text'>>) => {
    setMessages((prev) =>
      prev.map((m) => (m.id === id ? { ...m, ...patch } : m))
    );
  };

  return (
    <div className="h-screen w-screen flex items-stretch overflow-hidden bg-gradient-to-br from-orange-50 via-white to-red-50 p-4 gap-6">
      <DigitalAssistant
        messages={messages}
        cartItems={cartItems}
        onAddMessage={addMessage}
        onUpdateMessage={updateMessage}
        onAddToCart={addToCart}
        onUpsertCartItem={upsertCartItem}
        onUpdateQuantity={updateQuantity}
        onClearCart={clearCart}
      />
      <ShoppingCart
        items={cartItems}
        onUpdateQuantity={updateQuantity}
        onRemoveItem={removeFromCart}
        onClearCart={clearCart}
        onAddMessage={addMessage}
      />
    </div>
  );
}
